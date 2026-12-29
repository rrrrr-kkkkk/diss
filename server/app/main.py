import asyncio
from contextlib import asynccontextmanager
from secrets import token_bytes

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.openapi.docs import get_swagger_ui_html
from fastapi.responses import JSONResponse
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
from app.modules.work.controller import router as work_router
from app.modules.work.runner import WorkRunner
from app.modules.work.service import WorkService


def create_app(env=None, settings_path=None, cli=None, model_transport=None):
    env = environment() if env is None else env
    settings_path = settings_path or resolve_path(env.get("SETTINGS_FILE") or "data/settings.json")

    @asynccontextmanager
    async def lifespan(app):
        app.state.token = access_token(env)
        app.state.session_key = token_bytes(32)
        app.state.settings = SettingsService(settings_path, env, cli)
        active = app.state.settings.active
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
                app.state.llm_key_configured = any(provider["configured"] for provider in app.state.gateway.providers.catalog())
                await asyncio.to_thread(app.state.work.recover_interrupted)
                closing = asyncio.Event()
                worker = asyncio.create_task(WorkRunner(
                    app.state.work, app.state.gateway, app.state.knowledge, AssistantWorkflow(app.state.agents),
                ).run(closing))
                try:
                    yield
                finally:
                    closing.set()
                    await worker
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
        return await request.app.state.observer.record_request(request, call_next)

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
    app.include_router(work_router)
    app.include_router(llm_router)
    app.include_router(connection_router)
    app.include_router(settings_router)

    app.mount("/docs-assets", StaticFiles(directory=ROOT / "client/node_modules/swagger-ui-dist", check_dir=False), name="docs-assets")

    @app.get("/docs", include_in_schema=False)
    def docs():
        return get_swagger_ui_html(openapi_url="/openapi.json", title="Lumi API",
                                   swagger_js_url="/docs-assets/swagger-ui-bundle.js",
                                   swagger_css_url="/docs-assets/swagger-ui.css",
                                   swagger_favicon_url="/docs-assets/favicon-32x32.png", swagger_ui_parameters={"validatorUrl": None})

    return app


app = create_app()

