import asyncio
from typing import TypedDict
import re

from langgraph.graph import END, START, StateGraph
from langsmith import tracing_context

from app.modules.agents.service import normalized
from app.modules.llm.gateway import Exhausted
from app.modules.records.repository import RecordError


class RunState(TypedDict, total=False):
    job: dict
    run: dict
    cached: dict
    context: dict
    evidence: dict | None
    constraints: dict | None
    draft: dict | None
    critique: dict | None
    revision: dict | None


GUIDANCE = {
    "meeting": "Write a summary and attribute statements using speaker names from the transcript. Extract explicit "
               "commitments only. Write actionable titles including the specific deliverable or recipient when stated. "
               "Each commitment must contain a short verbatim transcript excerpt as evidence. Use the exact spelling "
               "of the explicitly assigned person's name. For a first-person commitment, use the identified speaker. "
               "Use null when the owner or calendar date is not explicit.",
    "presentation": "Create clear slides for the requested topic and content. Use a coherent opening, "
                    "supporting slides and a conclusion. Respect the selected presentation template. "
                    "Include a simple bar chart on a relevant slide only if comparable numeric values are supplied. "
                    "Leave chart empty when there is no source data for it.",
    "email": "Write an email draft with a subject and body. Keep any decision or promise unconfirmed unless "
             "it was provided by the user. Draft a clarification if necessary.",
}

SPEAKER_LINE = re.compile(r"^([^\W\d_][^:\n]{0,119}):\s*(.+)$")
SELF_COMMITMENT = re.compile(r"(?<!\w)(?:i\s+will|i['’]ll|i\s+can\s+take|main|मैं)(?!\w)")


def ground_commitments(items, transcript):
    source = normalized(transcript)
    speech = [match.groups() for line in transcript.splitlines() if (match := SPEAKER_LINE.match(line.strip()))]
    verified = []
    for item in items:
        evidence = normalized(item["evidence"])
        if evidence not in source:
            continue
        owner = item["owner"]
        if SELF_COMMITMENT.search(evidence):
            speakers = {speaker.strip() for speaker, line in speech if evidence in normalized(f"{speaker}: {line}")}
            if len(speakers) == 1:
                owner = next(iter(speakers))
            elif len(speakers) > 1:
                owner = None
        if owner and not re.search(rf"(?<!\w){re.escape(normalized(owner))}(?!\w)", source):
            owner = None
        verified.append({**item, "owner": owner})
    return verified


class AssistantWorkflow:
    def __init__(self, service):
        self.service = service
        self.gateway = service.gateway
        graph = StateGraph(RunState)
        graph.add_node("evidence", self.evidence)
        graph.add_node("constraints", self.constraints)
        graph.add_node("draft", self.draft)
        graph.add_node("critique", self.critique)
        graph.add_node("revision", self.revision)
        graph.add_edge(START, "evidence")
        graph.add_edge(START, "constraints")
        graph.add_edge(["evidence", "constraints"], "draft")
        graph.add_conditional_edges("draft", lambda state: "critique" if state["draft"] else END, ["critique", END])
        graph.add_conditional_edges("critique", lambda state: "revision" if state["critique"] else END, ["revision", END])
        graph.add_edge("revision", END)
        self.graph = graph.compile()

    async def step(self, state, name, instruction, extra=None):
        if name in state["cached"]:
            return {name: state["cached"][name]}
        job, run = state["job"], state["run"]
        if not await asyncio.to_thread(self.service.checkpoint, job, name, "running"):
            return {name: None}
        try:
            result = await self.gateway.run_assistant_step(
                job, run["kind"], name, instruction, {**state["context"], **(extra or {})}, job["payload"]["model_id"],
            )
            if name in {"draft", "revision"} and run["kind"] == "meeting":
                result["commitments"] = ground_commitments(result["commitments"], run["input"])
            if name in {"draft", "revision"} and run["kind"] == "presentation":
                numbers = {float(value.replace(",", "")) for value in re.findall(
                    r"(?<![\w.-])\d+(?:,\d{3})*(?:\.\d+)?", run["input"],
                )}
                for slide in result["slides"]:
                    slide["chart"] = [point for point in slide["chart"] if point["value"] in numbers]
        except (Exhausted, RecordError) as error:
            await asyncio.to_thread(self.service.checkpoint, job, name, "failed", error=str(error))
            return {name: None}
        if not await asyncio.to_thread(self.service.checkpoint, job, name, "finished", result):
            return {name: None}
        return {name: result}

    async def evidence(self, state):
        return await self.step(state, "evidence", "Extract source-supported facts and speaker attributions where present.")

    async def constraints(self, state):
        return await self.step(state, "constraints", "Identify uncertain facts, omissions, requested format and constraints.")

    async def draft(self, state):
        if not state["evidence"] or not state["constraints"]:
            return {"draft": None}
        return await self.step(state, "draft", GUIDANCE[state["run"]["kind"]], {
            "evidence": state["evidence"], "constraints": state["constraints"],
        })

    async def critique(self, state):
        return await self.step(state, "critique", "Check the draft against the source for attribution, factual errors, "
                               "invented commitments and missing details. Return issues, or an empty list.", {"draft": state["draft"]})

    async def revision(self, state):
        if not state["critique"]["issues"] and "revision" not in state["cached"]:
            saved = await asyncio.to_thread(self.service.checkpoint, state["job"], "revision", "finished", state["draft"])
            return {"revision": state["draft"] if saved else None}
        return await self.step(state, "revision", GUIDANCE[state["run"]["kind"]] + " Fix the critique in one pass.",
                               {"draft": state["draft"], "critique": state["critique"]})

    async def execute(self, job, closing):
        run = await asyncio.to_thread(self.service.detail, job["id"])
        cached = {row["name"]: row["result"] for row in run["steps"] if row["status"] == "finished"}
        context = {key: run[key] for key in ("title", "input", "template")}
        context["remembered_facts"] = await asyncio.to_thread(self.service.active_memory)
        with tracing_context(enabled=False):
            task = asyncio.create_task(self.graph.ainvoke({"job": job, "run": run, "cached": cached, "context": context}))
        try:
            while not task.done():
                await asyncio.wait({task}, timeout=0.2)
                if closing.is_set() or not await asyncio.to_thread(self.gateway.run_active, job):
                    return
            result = await task
        finally:
            if not task.done():
                task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if result.get("revision") is None:
            await asyncio.to_thread(self.service.work.fail, job, "Some steps did not finish. Resume to retry them.", False)
        else:
            await asyncio.to_thread(self.service.work.advance, job, state="finished", progress=100,
                                    output="Assistant result ready.", error=None)
