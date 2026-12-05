import type { Actor, PlanDraft, PlanId, PlanLifecycle, PlanStoreFaults } from "../../modules/plans/index.ts";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { isLegal, isPlanId, nextActions } from "../../modules/plans/index.ts";
import { isSessionId, userIdFromGithub } from "../../modules/identities/index.ts";
import type { CardId } from "../../modules/cards/index.ts";
import { CrashError } from "../faults/crash.ts";
import { DatabaseSync } from "node:sqlite";
import { SeededRandom } from "../world/rng.ts";
import type { SessionId } from "../../modules/identities/index.ts";
import { SqlitePlanStore } from "../../modules/plans/adapters.ts";
import { isCardId } from "../../modules/cards/index.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";

export interface PlansViolation {
  action: string;
  detail: string;
  invariantId: string;
  seed: number;
  stepIndex: number;
}

export interface PlansCoverage {
  crashPoints: Record<string, number>;
}

export interface PlansSeedRun {
  coverage: PlansCoverage;
  seed: number;
  violations: PlansViolation[];
}

const AT = "2026-12-05T00:00:00.000Z";
const CARD_RAW = "card-plans-sim-01";
const PLAN_RAW = "plan-sim-0001";
const CRASH_POINTS = ["after-begin", "before-commit", "after-commit"] as const;
type CrashPoint = (typeof CRASH_POINTS)[number];

const TABLES = [
  "plan",
  "plan_revision",
  "plan_step",
  "plan_step_run",
  "plan_question",
  "plan_validation",
  "plan_decision",
  "plan_work",
] as const;

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in sim");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in sim");
  }
  return value;
}

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in sim");
  }
  return value;
}

const OWNER: Actor = { id: userIdFromGithub(1), kind: "owner" };
const ROUTER: Actor = { kind: "router" };
const JUDGE: Actor = { kind: "judge", sessionId: sessionId("planssimjudge00001") };
const AGENT: Actor = { kind: "agent", sessionId: sessionId("planssimagent00001") };
const REVIEWER: Actor = { kind: "agent", sessionId: sessionId("planssimreview001") };

const DRAFT_A: PlanDraft = {
  body: "Alpha body",
  steps: [
    { dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" },
    { dependsOn: ["alpha"], key: "beta", repo: null, substeps: [], title: "Beta" },
  ],
};

const DRAFT_B: PlanDraft = {
  body: "Beta body",
  steps: [{ dependsOn: [], key: "alpha", repo: null, substeps: [], title: "Alpha" }],
};

let simRoot: string | null = null;

function plansSimRoot(): string {
  simRoot ??= mkdtempSync(join(tmpdir(), "tkitchen-plans-sim-"));
  return simRoot;
}

export function plansSimRootEmpty(): boolean {
  if (simRoot === null || !existsSync(simRoot)) {
    return true;
  }
  if (readdirSync(simRoot).length > 0) {
    return false;
  }
  rmSync(simRoot, { force: true, recursive: true });
  simRoot = null;
  return true;
}

export function plansSeedsFromEnv(defaultCount = 300): number[] {
  const single = process.env["DST_SEED"];
  if (single !== undefined && single.trim() !== "") {
    const parsed = Number.parseInt(single.trim(), 10);
    if (!Number.isFinite(parsed)) {
      throw new Error("invalid DST_SEED: " + single);
    }
    return [parsed];
  }
  const rawCount = process.env["DST_SEEDS"];
  const count = rawCount !== undefined && rawCount.trim() !== "" ? Number.parseInt(rawCount.trim(), 10) : defaultCount;
  if (!Number.isFinite(count) || count <= 0) {
    throw new Error("invalid DST_SEEDS: " + String(rawCount));
  }
  const seeds: number[] = [];
  for (let i = 1; i <= count; i += 1) {
    seeds.push(i);
  }
  return seeds;
}

export function formatPlansFailure(run: PlansSeedRun): string {
  const lines = [`DST_SEED=${String(run.seed)} failed (${String(run.violations.length)} violations)`];
  for (const violation of run.violations) {
    lines.push(
      `  step=${String(violation.stepIndex)} [${violation.invariantId}] ${violation.action}: ${violation.detail}`,
    );
  }
  return lines.join("\n");
}

function snapshot(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const parts: string[] = [];
  for (const table of TABLES) {
    const rows = db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).all();
    parts.push(`${table}:${JSON.stringify(rows)}`);
  }
  db.close();
  return parts.join("\n");
}

function runsSnapshot(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const rows = db.prepare("SELECT * FROM plan_step_run ORDER BY plan_id, key").all();
  db.close();
  return JSON.stringify(rows);
}

class FaultArmer {
  public armed: CrashPoint | null = null;
  public readonly coverage: Record<string, number> = {};
  public readonly faults: PlanStoreFaults = {
    at: (point) => {
      if (this.armed === point) {
        this.armed = null;
        this.coverage[point] = (this.coverage[point] ?? 0) + 1;
        throw new CrashError(`simulated crash at ${point}`);
      }
    },
  };
}

const OPS = [
  "open",
  "saveFresh",
  "saveFresh",
  "saveStale",
  "submit",
  "approve",
  "reject",
  "handOver",
  "question",
  "answer",
  "validate",
  "forceSubmit",
  "decide",
  "skip",
  "closeOwner",
  "closeRouter",
  "stepStart",
  "stepSubmit",
  "stepReview",
  "stepVerdict",
  "stepFeedback",
  "stepRework",
  "stepMerged",
  "stepFail",
  "stepRelease",
  "stepRetry",
] as const;

type Op = (typeof OPS)[number];
const ZERO = 0;

function textOf(row: Record<string, unknown>, name: string): string {
  const value = row[name];
  if (typeof value !== "string") {
    throw new Error("bad text column " + name);
  }
  return value;
}

function nullableTextOf(row: Record<string, unknown>, name: string): string | null {
  const value = row[name];
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new Error("bad text column " + name);
  }
  return value;
}

function intOf(row: Record<string, unknown>, name: string): number {
  const value = row[name];
  if (typeof value !== "number") {
    throw new Error("bad int column " + name);
  }
  return value;
}

function nullableIntOf(row: Record<string, unknown>, name: string): number | null {
  const value = row[name];
  if (value === null) {
    return null;
  }
  if (typeof value !== "number") {
    throw new Error("bad int column " + name);
  }
  return value;
}

function lifecycleFromDb(dbPath: string, plan: PlanLifecycle["plan"]): PlanLifecycle | null {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const stepsFor = (rev: number): PlanLifecycle["handedSteps"] =>
      (
        db
          .prepare(
            "SELECT key, title, repo, depends_on, substeps FROM plan_step WHERE plan_id = ? AND rev = ? ORDER BY position",
          )
          .all(plan.id, rev) as Record<string, unknown>[]
      ).map((row) => ({
        dependsOn: JSON.parse(textOf(row, "depends_on")) as string[],
        key: textOf(row, "key"),
        repo: nullableTextOf(row, "repo"),
        substeps: JSON.parse(textOf(row, "substeps")) as string[],
        title: textOf(row, "title"),
      }));
    const writerRow = (
      db
        .prepare("SELECT written_by_session FROM plan_revision WHERE plan_id = ? AND number = ?")
        .all(plan.id, plan.currentRev) as Record<string, unknown>[]
    )[0];
    return {
      currentWrittenBySession: writerRow === undefined ? null : nullableTextOf(writerRow, "written_by_session"),
      decisions: (
        db
          .prepare("SELECT seq, kind, rev, by, reason, at FROM plan_decision WHERE plan_id = ? ORDER BY seq")
          .all(plan.id) as Record<string, unknown>[]
      ).map((row) => ({
        at: textOf(row, "at"),
        by: textOf(row, "by"),
        kind: textOf(row, "kind") as PlanLifecycle["decisions"][number]["kind"],
        reason: nullableTextOf(row, "reason"),
        rev: nullableIntOf(row, "rev"),
        seq: intOf(row, "seq"),
      })),
      handedSteps: plan.handedOverRev === null ? [] : stepsFor(plan.handedOverRev),
      plan,
      questions: (
        db
          .prepare(
            "SELECT number, text, options, recommended, assumption, answer, answered_by, answered_at, incorporated_in FROM plan_question WHERE plan_id = ? ORDER BY number",
          )
          .all(plan.id) as Record<string, unknown>[]
      ).map((row) => ({
        answer: nullableTextOf(row, "answer"),
        answeredAt: nullableTextOf(row, "answered_at"),
        answeredBy: nullableTextOf(row, "answered_by"),
        assumption: nullableTextOf(row, "assumption"),
        incorporatedIn: nullableIntOf(row, "incorporated_in"),
        number: intOf(row, "number"),
        options: JSON.parse(textOf(row, "options")) as string[],
        recommended: nullableTextOf(row, "recommended"),
        text: textOf(row, "text"),
      })),
      stepRuns: (
        db
          .prepare(
            "SELECT key, status, session, review_session, pr_url, notes, releases, verdicts, version FROM plan_step_run WHERE plan_id = ? ORDER BY key",
          )
          .all(plan.id) as Record<string, unknown>[]
      ).map((row) => ({
        key: textOf(row, "key"),
        notes: nullableTextOf(row, "notes"),
        prUrl: nullableTextOf(row, "pr_url"),
        releases: intOf(row, "releases"),
        reviewSession: nullableTextOf(row, "review_session"),
        session: nullableTextOf(row, "session"),
        status: textOf(row, "status") as PlanLifecycle["stepRuns"][number]["status"],
        verdicts: intOf(row, "verdicts"),
        version: intOf(row, "version"),
      })),
      validations: (
        db
          .prepare(
            "SELECT rev, session, verdict, concerns, at FROM plan_validation WHERE plan_id = ? ORDER BY rev, session",
          )
          .all(plan.id) as Record<string, unknown>[]
      ).map((row) => ({
        at: textOf(row, "at"),
        concerns: textOf(row, "concerns"),
        rev: intOf(row, "rev"),
        session: textOf(row, "session"),
        verdict: textOf(row, "verdict") as "ready" | "not_ready",
      })),
    };
  } finally {
    db.close();
  }
}

export function runPlansSeed(seed: number): PlansSeedRun {
  const rng = new SeededRandom(seed);
  const dir = mkdtempSync(join(plansSimRoot(), `seed-${String(seed)}-`));
  const dbPath = join(dir, "kitchen.db");
  const violations: PlansViolation[] = [];
  const armer = new FaultArmer();
  let stores: (SqlitePlanStore | null)[] = [null, null];
  let stepIndex = 0;
  let currentOp = "init";

  const openStore = (index: number): SqlitePlanStore => new SqlitePlanStore(dbPath, armer.faults);
  stores = [openStore(0), openStore(1)];

  const note = (invariantId: string, detail: string): void => {
    violations.push({ action: currentOp, detail, invariantId, seed, stepIndex });
  };

  const closeStore = (index: number): void => {
    const store = stores[index];
    if (store !== null && store !== undefined) {
      try {
        store.close();
      } catch {
        // A crashed connection may already be closed; reopening is the recovery.
      }
      stores[index] = null;
    }
  };

  const pickStore = (): { index: number; store: SqlitePlanStore } => {
    const index = rng.nextInt(2);
    const store = stores[index] ?? openStore(index);
    stores[index] = store;
    return { index, store };
  };

  const checkInvariants = (before: string, beforeRuns: string, op: Op | "drive"): void => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const openPlans = db
      .prepare("SELECT COUNT(*) AS n FROM plan WHERE status NOT IN ('closed','skipped') GROUP BY card_id")
      .all() as Record<string, unknown>[];
    for (const row of openPlans) {
      if (Number(row["n"]) > 1) {
        note("INV-019", "card has more than one open plan");
      }
    }
    const approvedRows = db
      .prepare("SELECT approved_rev, current_rev FROM plan WHERE status = 'approved'")
      .all() as Record<string, unknown>[];
    for (const row of approvedRows) {
      if (row["approved_rev"] !== row["current_rev"]) {
        note("INV-022", "approved plan has approved_rev != current_rev");
      }
    }
    const validations = db
      .prepare(
        "SELECT v.session AS session, r.written_by_session AS writer FROM plan_validation v JOIN plan_revision r ON r.plan_id = v.plan_id AND r.number = v.rev",
      )
      .all() as Record<string, unknown>[];
    for (const row of validations) {
      if (row["writer"] !== null && row["session"] === row["writer"]) {
        note("INV-020", "a session validated its own revision");
      }
    }
    const runs = db.prepare("SELECT session, review_session FROM plan_step_run").all() as Record<string, unknown>[];
    for (const row of runs) {
      if (row["review_session"] !== null && row["session"] !== null && row["review_session"] === row["session"]) {
        note("INV-020", "a session reviewed its own step");
      }
    }
    db.close();
    if (op === "saveStale" && snapshot(dbPath) !== before) {
      note("INV-016", "a stale save changed rows");
    }
    if (op === "saveFresh" && runsSnapshot(dbPath) !== beforeRuns) {
      const beforeRows = new Map(
        (JSON.parse(beforeRuns) as Record<string, unknown>[]).map((row) => [String(row["key"]), JSON.stringify(row)]),
      );
      const afterRows = JSON.parse(runsSnapshot(dbPath)) as Record<string, unknown>[];
      for (const row of afterRows) {
        const prior = beforeRows.get(String(row["key"]));
        if (prior !== undefined && prior !== JSON.stringify(row)) {
          note("INV-018", "a save changed an existing step run");
        }
      }
    }
    const { store } = pickStore();
    const view = store.view(cardId(CARD_RAW));
    if (view !== null) {
      const lifecycle = lifecycleFromDb(dbPath, view.plan);
      if (lifecycle !== null) {
        if (JSON.stringify(nextActions(lifecycle)) !== JSON.stringify(view.actions)) {
          note("INV-017", "view actions disagree with nextActions on the stored state");
        }
        for (const action of view.actions) {
          const actor: Actor = action.takenBy === "person" ? OWNER : action.takenBy === "router" ? ROUTER : JUDGE;
          const command =
            action.kind === "answer_question"
              ? ({ kind: "answer_question", question: action.question ?? 1 } as const)
              : action.kind === "implement" ||
                  action.kind === "review" ||
                  action.kind === "rework" ||
                  action.kind === "merge" ||
                  action.kind === "step_failed"
                ? ({ kind: action.kind, stepKey: action.stepKey ?? "" } as const)
                : ({ kind: action.kind } as const);
          if (!isLegal(lifecycle, command, actor).ok) {
            note("INV-017", `to-do ${action.kind} is not legal for ${action.takenBy}`);
          }
        }
      }
    }
  };

  const runOp = (op: Op): void => {
    currentOp = op;
    stepIndex += 1;
    const before = snapshot(dbPath);
    const beforeRuns = runsSnapshot(dbPath);
    const { index, store } = pickStore();
    const loaded = store.load(planId(PLAN_RAW));
    const view = store.view(cardId(CARD_RAW));
    if (rng.next() < 0.15) {
      armer.armed = CRASH_POINTS[rng.nextInt(CRASH_POINTS.length)] ?? "after-begin";
    }
    let staleStep = false;
    try {
      switch (op) {
        case "open": {
          store.open({ at: AT, by: OWNER, cardId: cardId(CARD_RAW), id: planId(PLAN_RAW), repo: null });
          break;
        }
        case "saveFresh": {
          if (loaded !== null) {
            store.save({
              at: AT,
              baseRev: loaded.currentRev,
              by: JUDGE,
              draft: rng.next() < 0.5 ? DRAFT_A : DRAFT_B,
              incorporates: (view?.questions ?? []).filter((q) => q.answer !== null).map((q) => q.number),
              planId: planId(PLAN_RAW),
            });
          }
          break;
        }
        case "saveStale": {
          if (loaded !== null) {
            store.save({
              at: AT,
              baseRev: loaded.currentRev > ZERO ? ZERO : 99,
              by: JUDGE,
              draft: DRAFT_B,
              incorporates: [],
              planId: planId(PLAN_RAW),
            });
          }
          break;
        }
        case "submit": {
          store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: planId(PLAN_RAW) });
          break;
        }
        case "approve": {
          store.act({ action: { kind: "approve" }, at: AT, by: OWNER, planId: planId(PLAN_RAW) });
          break;
        }
        case "reject": {
          store.act({ action: { kind: "reject" }, at: AT, by: OWNER, planId: planId(PLAN_RAW) });
          break;
        }
        case "handOver": {
          store.act({ action: { kind: "hand_over" }, at: AT, by: OWNER, planId: planId(PLAN_RAW) });
          break;
        }
        case "question": {
          store.act({
            action: { kind: "question", options: ["a"], text: "Which?" },
            at: AT,
            by: JUDGE,
            planId: planId(PLAN_RAW),
          });
          break;
        }
        case "answer": {
          store.act({
            action: { answer: "a", kind: "answer", number: 1 },
            at: AT,
            by: OWNER,
            planId: planId(PLAN_RAW),
          });
          break;
        }
        case "validate": {
          store.act({
            action: { concerns: "", kind: "validate", verdict: rng.next() < 0.7 ? "ready" : "not_ready" },
            at: AT,
            by: REVIEWER,
            planId: planId(PLAN_RAW),
          });
          break;
        }
        case "forceSubmit": {
          store.act({ action: { kind: "force_submit" }, at: AT, by: OWNER, planId: planId(PLAN_RAW) });
          break;
        }
        case "decide": {
          store.act({
            action: { decision: "submit", kind: "decide_escalation" },
            at: AT,
            by: OWNER,
            planId: planId(PLAN_RAW),
          });
          break;
        }
        case "skip": {
          store.act({ action: { kind: "skip", reason: "sim" }, at: AT, by: OWNER, planId: planId(PLAN_RAW) });
          break;
        }
        case "closeOwner": {
          store.act({ action: { kind: "close" }, at: AT, by: OWNER, planId: planId(PLAN_RAW) });
          break;
        }
        case "closeRouter": {
          store.act({ action: { kind: "close" }, at: AT, by: ROUTER, planId: planId(PLAN_RAW) });
          break;
        }
        case "stepStart":
        case "stepSubmit":
        case "stepReview":
        case "stepVerdict":
        case "stepFeedback":
        case "stepRework":
        case "stepMerged":
        case "stepFail":
        case "stepRelease":
        case "stepRetry": {
          const entry = view?.steps[rng.nextInt(Math.max(view.steps.length, 1))];
          if (view !== null && entry !== undefined) {
            staleStep = rng.next() < 0.25;
            const action =
              op === "stepStart"
                ? ({ kind: "start" } as const)
                : op === "stepSubmit"
                  ? ({ kind: "submit_for_review", prUrl: "https://example.invalid/pr" } as const)
                  : op === "stepReview"
                    ? ({ kind: "review_start" } as const)
                    : op === "stepVerdict"
                      ? ({ kind: "approve_review" } as const)
                      : op === "stepFeedback"
                        ? ({ kind: "feedback" } as const)
                        : op === "stepRework"
                          ? ({ kind: "rework" } as const)
                          : op === "stepMerged"
                            ? ({ kind: "merged" } as const)
                            : op === "stepFail"
                              ? ({ kind: "fail" } as const)
                              : op === "stepRelease"
                                ? ({ kind: "release" } as const)
                                : ({ kind: "retry" } as const);
            const by =
              op === "stepFeedback" || op === "stepMerged"
                ? ROUTER
                : op === "stepRetry"
                  ? OWNER
                  : op === "stepReview" || op === "stepVerdict"
                    ? REVIEWER
                    : AGENT;
            store.stepAct({
              action,
              at: AT,
              by,
              expectedVersion: entry.run.version + (staleStep ? 99 : ZERO),
              key: entry.def.key,
              planId: planId(PLAN_RAW),
            });
          }
          break;
        }
      }
    } catch (error) {
      if (error instanceof CrashError) {
        closeStore(index);
        stores[index] = openStore(index);
      } else {
        throw error;
      }
    } finally {
      armer.armed = null;
    }
    if (staleStep && snapshot(dbPath) !== before) {
      // Only a stale step write that landed would change rows; refused/stale
      // Writes from a legal position may still be preceded by no change.
      const after = snapshot(dbPath);
      if (after !== before) {
        // Distinguish: a stale stepAct returns stale without writes, so any
        // Change here is a violation only when the stepAct was stale; the
        // Op itself does no other writes.
        note("INV-021", "a stale step write changed rows");
      }
    }
    checkInvariants(before, beforeRuns, op);
  };

  try {
    store0Init(stores);
    const opCount = 40;
    for (let i = 0; i < opCount; i += 1) {
      runOp(OPS[rng.nextInt(OPS.length)] ?? "open");
    }
    driveToClosed();
  } finally {
    for (let index = 0; index < stores.length; index += 1) {
      closeStore(index);
    }
    rmSync(dir, { force: true, recursive: true });
  }

  return { coverage: { crashPoints: armer.coverage }, seed, violations };

  function store0Init(list: (SqlitePlanStore | null)[]): void {
    const store = list[0];
    if (store !== null && store !== undefined) {
      store.open({ at: AT, by: OWNER, cardId: cardId(CARD_RAW), id: planId(PLAN_RAW), repo: null });
    }
  }

  function driveToClosed(): void {
    currentOp = "drive";
    const { store } = pickStore();
    let driveId = planId(PLAN_RAW);
    let guard = 0;
    for (;;) {
      guard += 1;
      if (guard > 80) {
        const stuck = store.view(cardId(CARD_RAW));
        note(
          "PRG-004",
          `drive to closed did not finish: status=${String(stuck?.plan.status)} actions=${JSON.stringify(
            stuck?.actions,
          )} steps=${JSON.stringify(stuck?.steps.map((entry) => entry.run))}`,
        );
        return;
      }
      const view = store.view(cardId(CARD_RAW));
      if (view === null) {
        const ended = store.load(driveId);
        if (ended?.status === "closed") {
          return;
        }
        driveId = planId(`plan-sim-d${String(guard).padStart(4, "0")}`);
        store.open({ at: AT, by: OWNER, cardId: cardId(CARD_RAW), id: driveId, repo: null });
        continue;
      }
      driveId = view.plan.id;
      const action = view.actions[0];
      if (action === undefined) {
        note("PRG-004", `no to-do action in status ${view.plan.status}`);
        return;
      }
      const pid = driveId;
      switch (action.kind) {
        case "answer_question": {
          store.act({
            action: { answer: "a", kind: "answer", number: action.question ?? 1 },
            at: AT,
            by: OWNER,
            planId: pid,
          });
          break;
        }
        case "approve": {
          store.act({ action: { kind: "approve" }, at: AT, by: OWNER, planId: pid });
          break;
        }
        case "decide_escalation": {
          store.act({ action: { decision: "submit", kind: "decide_escalation" }, at: AT, by: OWNER, planId: pid });
          break;
        }
        case "plan":
        case "revise": {
          store.save({
            at: AT,
            baseRev: view.plan.currentRev,
            by: JUDGE,
            draft: { body: "Drive rev " + String(view.plan.currentRev + 1), steps: DRAFT_A.steps },
            incorporates: view.questions.filter((q) => q.answer !== null).map((q) => q.number),
            planId: pid,
          });
          break;
        }
        case "verify": {
          store.act({
            action: { concerns: "", kind: "validate", verdict: "ready" },
            at: AT,
            by: REVIEWER,
            planId: pid,
          });
          break;
        }
        case "submit": {
          store.act({ action: { kind: "submit" }, at: AT, by: ROUTER, planId: pid });
          break;
        }
        case "hand_over": {
          store.act({ action: { kind: "hand_over" }, at: AT, by: OWNER, planId: pid });
          break;
        }
        case "implement": {
          const entry = view.steps.find((item) => item.def.key === action.stepKey);
          if (entry === undefined) {
            break;
          }
          store.stepAct({
            action: { kind: "start" },
            at: AT,
            by: AGENT,
            expectedVersion: entry.run.version,
            key: entry.def.key,
            planId: pid,
          });
          const next = store.view(cardId(CARD_RAW))?.steps.find((item) => item.def.key === action.stepKey);
          if (next?.run.status === "in_progress") {
            store.stepAct({
              action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
              at: AT,
              by: AGENT,
              expectedVersion: next.run.version,
              key: next.def.key,
              planId: pid,
            });
          }
          break;
        }
        case "review": {
          const entry = view.steps.find((item) => item.def.key === action.stepKey);
          if (entry === undefined) {
            break;
          }
          store.stepAct({
            action: { kind: "review_start" },
            at: AT,
            by: REVIEWER,
            expectedVersion: entry.run.version,
            key: entry.def.key,
            planId: pid,
          });
          const next = store.view(cardId(CARD_RAW))?.steps.find((item) => item.def.key === action.stepKey);
          if (next?.run.status === "in_review") {
            store.stepAct({
              action: { kind: "approve_review" },
              at: AT,
              by: REVIEWER,
              expectedVersion: next.run.version,
              key: next.def.key,
              planId: pid,
            });
          }
          break;
        }
        case "rework": {
          const entry = view.steps.find((item) => item.def.key === action.stepKey);
          if (entry === undefined) {
            break;
          }
          store.stepAct({
            action: { kind: "rework" },
            at: AT,
            by: AGENT,
            expectedVersion: entry.run.version,
            key: entry.def.key,
            planId: pid,
          });
          const next = store.view(cardId(CARD_RAW))?.steps.find((item) => item.def.key === action.stepKey);
          if (next?.run.status === "in_progress") {
            store.stepAct({
              action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
              at: AT,
              by: AGENT,
              expectedVersion: next.run.version,
              key: next.def.key,
              planId: pid,
            });
          }
          break;
        }
        case "merge": {
          const entry = view.steps.find((item) => item.def.key === action.stepKey);
          if (entry === undefined) {
            break;
          }
          store.stepAct({
            action: { kind: "merged" },
            at: AT,
            by: ROUTER,
            expectedVersion: entry.run.version,
            key: entry.def.key,
            planId: pid,
          });
          break;
        }
        case "step_failed": {
          const entry = view.steps.find((item) => item.def.key === action.stepKey);
          if (entry === undefined) {
            break;
          }
          store.stepAct({
            action: { kind: "retry" },
            at: AT,
            by: OWNER,
            expectedVersion: entry.run.version,
            key: entry.def.key,
            planId: pid,
          });
          const next = store.view(cardId(CARD_RAW))?.steps.find((item) => item.def.key === action.stepKey);
          if (next?.run.status === "in_progress") {
            store.stepAct({
              action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
              at: AT,
              by: AGENT,
              expectedVersion: next.run.version,
              key: next.def.key,
              planId: pid,
            });
          }
          break;
        }
        case "close": {
          store.act({ action: { kind: "close" }, at: AT, by: ROUTER, planId: pid });
          break;
        }
      }
      const after = store.load(pid);
      if (after?.status === "closed") {
        return;
      }
    }
  }
}
