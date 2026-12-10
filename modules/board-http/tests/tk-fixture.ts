import type { Actor, PlanDraft, PlanId, RunId, StepRun, WorkId, WorkRole } from "../../plans/index.ts";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import { startBoardServer, startTkServer } from "../adapters.ts";
import type { CardId } from "../../cards/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import type { TkServer } from "../index.ts";
import { isCardId } from "../../cards/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const CLEANUP_RETRIES = 3;
const FIRST_REV = 1;
const MAX_RUNS = 3;
const NO_REV = 0;
const OWNER_GITHUB_ID = 1;
const RECORDED_MEMBER = "github:2";
const RECORDED_ANSWER = "yes";

function planIdOf(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function runIdOf(value: string): RunId {
  if (!isRunId(value)) {
    throw new Error("bad run id in test");
  }
  return value;
}

function workIdOf(value: string): WorkId {
  if (!isWorkId(value)) {
    throw new Error("bad work id in test");
  }
  return value;
}

function cardIdOf(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

const PLAN = planIdOf("plan-0001");
const OTHER_PLAN = planIdOf("plan-0002");
const CARD = cardIdOf("card-0001");
const OWNER: Actor = { id: userIdFromGithub(OWNER_GITHUB_ID), kind: "owner" };
const ROUTER: Actor = { kind: "router" };

const DRAFT: PlanDraft = {
  body: "Plan body",
  steps: [
    { dependsOn: [], key: "alpha", repo: null, substeps: ["one"], title: "Alpha" },
    { dependsOn: ["alpha"], key: "beta", repo: null, substeps: [], title: "Beta" },
  ],
};

interface TkWorld {
  readonly server: TkServer;
  readonly store: SqlitePlanStore;
  readonly wakes: readonly PlanId[];
}

interface Grant {
  readonly requestedBy?: string;
  readonly rev?: number;
  readonly role: WorkRole;
  readonly stepKey: string | null;
  readonly tag: string;
  readonly token: string;
}

interface TkAnswer {
  readonly body: Readonly<Record<string, unknown>>;
  readonly status: number;
}

interface TkCall {
  readonly body?: unknown;
  readonly method?: "GET" | "POST";
  readonly plan?: PlanId;
  readonly route: string;
  readonly token: string | null;
}

type WriteHook = (planId: PlanId) => void;

async function openWorld(dir: string, onWriteHook: WriteHook | undefined): Promise<TkWorld> {
  const store = new SqlitePlanStore(`${dir}/kitchen.db`);
  store.open({ at: AT, by: OWNER, cardId: CARD, id: PLAN, repo: null });
  const wakes: PlanId[] = [];
  const server = await startTkServer({
    clock: { now: () => new Date(AT) },
    hasMemberAnswer: (claim) => claim.member === RECORDED_MEMBER && claim.answer === RECORDED_ANSWER,
    onWrite: (planId) => {
      wakes.push(planId);
      if (typeof onWriteHook === "function") {
        onWriteHook(planId);
      }
    },
    store,
  });
  return { server, store, wakes };
}

async function withTk(run: (world: TkWorld) => Promise<void> | void, onWriteHook?: WriteHook): Promise<void> {
  const { mkdtemp, rm } = process.getBuiltinModule("node:fs/promises");
  const { tmpdir } = process.getBuiltinModule("node:os");
  const dir = await mkdtemp(`${tmpdir()}/tkitchen-tk-`);
  const world = await openWorld(dir, onWriteHook);
  try {
    await run(world);
  } finally {
    await world.server.close();
    world.store.close();
    await rm(dir, { force: true, maxRetries: CLEANUP_RETRIES, recursive: true });
  }
}

async function withBoard(run: (url: string) => Promise<void>): Promise<void> {
  const { mkdtemp, rm, writeFile } = process.getBuiltinModule("node:fs/promises");
  const { tmpdir } = process.getBuiltinModule("node:os");
  const webRoot = await mkdtemp(`${tmpdir()}/tkitchen-tk-board-`);
  await writeFile(`${webRoot}/index.html`, "<h1>board page</h1>\n");
  const board = await startBoardServer({ host: "127.0.0.1", port: NO_REV, webRoot });
  try {
    await run(board.url);
  } finally {
    await board.close();
    await rm(webRoot, { force: true, recursive: true });
  }
}

function grant(world: TkWorld, spec: Grant): RunId {
  const runId = runIdOf(`runsession${spec.tag}`);
  world.store.enqueueWork({
    at: AT,
    brief: `brief for ${spec.role}`,
    executor: null,
    id: workIdOf(`work-${spec.tag}`),
    planId: PLAN,
    requestedBy: spec.requestedBy ?? "judge-session-1",
    resumeFrom: null,
    rev: spec.rev ?? FIRST_REV,
    role: spec.role,
    stepKey: spec.stepKey,
  });
  const claimed = world.store.claimNextWork({ at: AT, maxRuns: MAX_RUNS, runId, token: spec.token });
  if (claimed.kind !== "claimed") {
    throw new Error("test grant was not claimed");
  }
  return runId;
}

function headersOf(call: TkCall): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (call.token !== null) {
    headers["authorization"] = `Bearer ${call.token}`;
  }
  return headers;
}

function initOf(call: TkCall): RequestInit {
  const base = { headers: headersOf(call), method: call.method ?? "POST" };
  if (base.method === "GET") {
    return base;
  }
  return { ...base, body: JSON.stringify(call.body ?? {}) };
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value));
  }
  return {};
}

async function tk(world: TkWorld, call: TkCall): Promise<TkAnswer> {
  const plan = call.plan ?? PLAN;
  const response = await fetch(`${world.server.url}/v1/tk/plans/${plan}/${call.route}`, initOf(call));
  const body: unknown = await response.json();
  return { body: recordOf(body), status: response.status };
}

function snapshot(world: TkWorld): string {
  return JSON.stringify({
    plan: world.store.load(PLAN),
    runs: world.store.listRuns(PLAN),
    view: world.store.view(CARD),
    work: world.store.listWork(PLAN),
  });
}

function approveAndHandOver(world: TkWorld): void {
  world.store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: PLAN });
  world.store.act({ action: { kind: "approve", rev: FIRST_REV }, at: AT, by: OWNER, planId: PLAN });
  world.store.act({ action: { kind: "hand_over", rev: FIRST_REV }, at: AT, by: OWNER, planId: PLAN });
}

function stepRun(world: TkWorld, key: string): StepRun {
  const view = world.store.view(CARD);
  if (view === null) {
    throw new Error("plan view is missing in test");
  }
  const step = view.steps.find((item) => item.def.key === key) ?? null;
  if (step === null) {
    throw new Error(`step ${key} is missing in test`);
  }
  return step.run;
}

function verdicts(world: TkWorld): readonly string[] {
  const view = world.store.view(CARD);
  if (view === null) {
    throw new Error("plan view is missing in test");
  }
  return view.validation.map((item) => item.verdict);
}

export { DRAFT, FIRST_REV, NO_REV, OTHER_PLAN, PLAN, RECORDED_ANSWER, RECORDED_MEMBER };
export { approveAndHandOver, grant, snapshot, stepRun, tk, verdicts, withBoard, withTk };
export type { TkAnswer, TkWorld };
