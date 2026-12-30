import asyncio
from contextlib import asynccontextmanager
from secrets import token_bytes
from threading import Lock
from time import perf_counter

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import OperationalError

from app.core.config import ROOT, access_token, environment, local_profile, resolve_path
from app.core.database import data_path, initialize_database, make_engine
from app.core.logger import Observability
from app.core.request_limits import RequestLimits
from app.modules.agents.controller import router as agents_router
from app.modules.agents.service import AgentService
from app.modules.agents.workflow import AssistantWorkflow
from app.modules.calendar.controller import router as calendar_router
from app.modules.calendar.service import CalendarService
from app.modules.files.controller import router as files_router
from app.modules.files.service import FolderService
from app.modules.knowledge.controller import router as knowledge_router
from app.modules.knowledge.service import KnowledgeService
from app.modules.llm.controller import router as llm_router
from app.modules.llm.gateway import Gateway
from app.modules.connection.controller import router as connection_router
from app.modules.records.controller import router as records_router
from app.modules.records.repository import RecordError, RecordRepository
from app.modules.records.schema import RecordView
from app.modules.settings.controller import router as settings_router
from app.modules.settings.service import SettingsService
from app.modules.safety.controller import router as safety_router
from app.modules.safety.service import SafetyService
from app.modules.automation.routing import router as routing_router
from app.modules.automation.mcp_tools import router as mcp_router
from app.modules.automation.mail import WorkflowMailer, process_mail
from app.modules.automation.workflows import router as workflows_router, review_router, review_message, start_due_workflows
from app.modules.work.controller import router as work_router
from app.modules.work.runner import WorkRunner
from app.modules.work.service import WorkService
from app.modules.work.service import stamp
from app.modules.monitoring.controller import router as monitoring_router


def create_app(env=None, settings_path=None, cli=None, model_transport=None):
    env = environment() if env is None else env
    settings_path = settings_path or resolve_path(env.get("SETTINGS_FILE") or "data/settings.json")

    @asynccontextmanager
    async def lifespan(app):
        app.state.token = access_token(env)
        app.state.session_key = token_bytes(32)
        app.state.settings = SettingsService(settings_path, env, cli)
        app.state.mcp_config = env.get("LUMI_MCP_SERVERS") or "{}"
        app.state.mailer = WorkflowMailer(env)
        active = app.state.settings.active
        app.state.review_page_url = env.get("LUMI_REVIEW_PAGE_URL") or f"http://127.0.0.1:{active['api_port']}/workflow-review"
        app.state.profile = local_profile(env)
        engine = make_engine(env, active["data_folder"])
        try:
            initialize_database(engine)
            app.state.records = RecordRepository(engine)
            app.state.calendar = CalendarService(app.state.records)
            app.state.files = FolderService(engine)
            log_file = data_path(active["data_folder"], "logs/app.log")
            app.state.observer = Observability(log_file, active["log_level"])
            try:
                app.state.work = WorkService(engine, app.state.observer, lambda: app.state.settings.active["max_parallel_jobs"])
                app.state.knowledge = KnowledgeService(app.state.work)
                app.state.gateway = Gateway(env, app.state.work, app.state.records, app.state.calendar,
                                            app.state.settings, app.state.profile, transport=model_transport)
                app.state.agents = AgentService(app.state.work, app.state.gateway)
                app.state.gateway.memory = app.state.agents
                app.state.safety = SafetyService(app.state.work, app.state.settings, data_path(active["data_folder"], ".audit-key"))
                app.state.gateway.safety = app.state.safety
                app.state.knowledge.safety = app.state.safety
                app.state.maintenance = False
                app.state.active_requests = 0
                app.state.llm_key_configured = any(provider["configured"] for provider in app.state.gateway.providers.catalog())
                app.state.started_at = stamp()
                app.state.quality_lock = Lock()
                recovery_started = perf_counter()
                app.state.recovered_jobs = await asyncio.to_thread(app.state.work.recover_interrupted)
                app.state.recovery_ms = round((perf_counter() - recovery_started) * 1000, 1)
                while await asyncio.to_thread(process_mail, app.state, review_message, recover=True):
                    pass
                def start_worker():
                    app.state.worker_closing = asyncio.Event()
                    app.state.worker = asyncio.create_task(WorkRunner(
                        app.state.work, app.state.gateway, app.state.knowledge, AssistantWorkflow(app.state.agents),
                        workflow_schedule=lambda: start_due_workflows(app.state),
                    ).run(app.state.worker_closing))

                app.state.start_worker = start_worker
                start_worker()
                try:
                    yield
                finally:
                    app.state.worker_closing.set()
                    await app.state.worker
            finally:
                app.state.observer.close()
        finally:
            engine.dispose()

    app = FastAPI(title="Lumi Local API", version="1.0.0", docs_url=None, redoc_url=None, lifespan=lifespan)
    app.add_middleware(RequestLimits)
    app.add_middleware(CORSMiddleware, allow_origin_regex=r"https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?",
                       allow_methods=["GET", "POST", "PATCH"], allow_headers=["Authorization", "Content-Type"])

    @app.middleware("http")
    async def observe(request, call_next):
        state = request.app.state
        if state.maintenance:
            return JSONResponse(status_code=503, content={"detail": "Workspace maintenance is in progress."})
        state.active_requests += 1
        try:
            response = await state.observer.record_request(request, call_next)
            if request.url.path.startswith("/api/"):
                response.headers["Cache-Control"] = "no-store"
            return response
        finally:
            state.active_requests -= 1

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError):
        return JSONResponse(status_code=422, content={"detail": "Invalid request fields or values"})

    @app.exception_handler(OperationalError)
    async def database_error(request: Request, error: OperationalError):
        return JSONResponse(status_code=503, content={"detail": "Local storage is unavailable. Check permissions and retry."})

    @app.exception_handler(RecordError)
    async def record_error(request: Request, error: RecordError):
        detail = str(error)
        if error.current is not None:
            detail = {"message": detail, "current": RecordView.model_validate(error.current).model_dump(mode="json")}
        return JSONResponse(status_code=error.status, content={"detail": detail})

    app.include_router(records_router, prefix="/api", include_in_schema=False)
    app.include_router(records_router, prefix="/api/v1")
    app.include_router(calendar_router)
    app.include_router(files_router)
    app.include_router(knowledge_router)
    app.include_router(agents_router)
    app.include_router(safety_router)
    app.include_router(routing_router)
    app.include_router(mcp_router)
    app.include_router(review_router)
    app.include_router(workflows_router)
    app.include_router(work_router)
    app.include_router(llm_router)
    app.include_router(monitoring_router)
    app.include_router(connection_router)
    app.include_router(settings_router)

    app.mount("/docs-assets", StaticFiles(directory=ROOT / "client/node_modules/swagger-ui-dist", check_dir=False), name="docs-assets")

    @app.get("/docs", include_in_schema=False)
    def docs():
        return get_swagger_ui_html(openapi_url="/openapi.json", title="Lumi API",
                                   swagger_js_url="/docs-assets/swagger-ui-bundle.js",
                                   swagger_css_url="/docs-assets/swagger-ui.css",
                                   swagger_favicon_url="/docs-assets/favicon-32x32.png", swagger_ui_parameters={"validatorUrl": None})

    client_build = ROOT / "client/dist"
    if (client_build / "index.html").is_file():
        app.mount("/assets", StaticFiles(directory=client_build / "assets", check_dir=False), name="client-assets")

        @app.exception_handler(404)
        async def frontend(request: Request, error):
            first = request.url.path.lstrip("/").split("/", 1)[0]
            if request.method == "GET" and request.scope.get("route") is None and first not in {"api", "openapi.json", "docs-assets", "assets"} and "." not in first:
                return FileResponse(client_build / "index.html", headers={"Cache-Control": "no-cache"})
            return await http_exception_handler(request, error)

    return app


app = create_app()

