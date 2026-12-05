import type {
  ActOutcome,
  Actor,
  Plan,
  PlanCommand,
  PlanDecision,
  PlanId,
  PlanLifecycle,
  PlanStepDraft,
  PlanValidation,
  StepRun,
} from "../index.ts";
import { SeededStore, canonical } from "./seeded-store.ts";
import {
  applyPlanAction,
  applyStepAction,
  checkMoves,
  escalationDue,
  isLegal,
  isPlanId,
  nextActions,
  planHash,
} from "../index.ts";
import { describe, expect, it } from "vitest";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import { isTodoMove, listedMoves } from "./listed-moves.ts";
import type { CardId } from "../../cards/index.ts";
import type { SessionId } from "../../identities/index.ts";
import { isCardId } from "../../cards/index.ts";
import { readFileSync } from "node:fs";

const AT = "2026-12-05T00:00:00.000Z";
const ZERO = 0;
const ONE = 1;
const SQLITE_STRIDE = 8;
const SESSION_A = "modelsessionaaaa01";
const SESSION_B = "modelsessionbbbb01";

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const OWNER: Actor = { id: userIdFromGithub(ONE), kind: "owner" };
const ROUTER: Actor = { kind: "router" };
const JUDGE: Actor = { kind: "judge", onBehalfOf: userIdFromGithub(ONE), sessionId: sessionId(SESSION_A) };
const AGENT_A: Actor = { kind: "agent", sessionId: sessionId(SESSION_A) };
const AGENT_B: Actor = { kind: "agent", sessionId: sessionId(SESSION_B) };

function planId(value: string): PlanId {
  if (!isPlanId(value)) {
    throw new Error("bad plan id in test");
  }
  return value;
}

function cardId(value: string): CardId {
  if (!isCardId(value)) {
    throw new Error("bad card id in test");
  }
  return value;
}

interface ModelRun {
  releases: number;
  session: string | null;
  status: StepRun["status"];
  verdicts: number;
}

interface ModelPlan {
  approvedRev: number | null;
  contents: (string | null)[];
  escalated: boolean;
  forced: boolean;
  handedOverRev: number | null;
  incorporated: boolean;
  question: string;
  rejected: boolean[];
  rev: number;
  runs: Record<string, ModelRun>;
  status: Plan["status"];
  validation: ({ by: string; verdict: "ready" | "not_ready" } | null)[];
  writers: (string | null)[];
}

const FIXTURE = JSON.parse(readFileSync(new URL("fixtures/model-states.json", import.meta.url), "utf8")) as ModelPlan[];

function stepsOf(content: string | null | undefined): PlanStepDraft[] {
  if (content === "full") {
    return [
      { dependsOn: [], key: "s0", repo: null, substeps: [], title: "Step s0" },
      { dependsOn: ["s0"], key: "s1", repo: null, substeps: [], title: "Step s1" },
    ];
  }
  if (content === "short") {
    return [{ dependsOn: [], key: "s0", repo: null, substeps: [], title: "Step s0" }];
  }
  return [];
}

function sessionFor(name: string | null): string | null {
  if (name === "A") {
    return SESSION_A;
  }
  if (name === "B") {
    return SESSION_B;
  }
  return null;
}

function reviewSessionOf(status: StepRun["status"], holder: string | null): string | null {
  if (status !== "in_review") {
    return null;
  }
  if (holder === "B") {
    return SESSION_A;
  }
  return SESSION_B;
}

function convert(model: ModelPlan): PlanLifecycle {
  let { rev } = model;
  const contents = [...model.contents];
  const validation = [...model.validation];
  const rejected = [...model.rejected];
  const writers = [...model.writers];
  if (model.escalated && rev < 3) {
    while (contents.length <= 3) {
      contents.push(contents[rev] ?? null);
      writers.push(writers[rev] ?? null);
      rejected.push(false);
      validation.push(null);
    }
    rev = 3;
  }
  const validations: PlanValidation[] = [];
  validation.forEach((entry, index) => {
    if (entry !== null && index > 0) {
      validations.push({
        at: AT,
        concerns: "",
        rev: index,
        session: sessionFor(entry.by) ?? SESSION_B,
        verdict: entry.verdict,
      });
    }
  });
  if (model.escalated) {
    for (const streakRev of [rev, rev - 1, rev - 2]) {
      if (streakRev > 0 && !validations.some((item) => item.rev === streakRev && item.verdict === "not_ready")) {
        validations.push({ at: AT, concerns: "", rev: streakRev, session: SESSION_B, verdict: "not_ready" });
      }
    }
  }
  let decisions: PlanDecision[] = [];
  let seq = 0;
  rejected.forEach((wasRejected, index) => {
    if (wasRejected && index > 0) {
      seq += 1;
      decisions.push({ at: AT, by: "github:1", kind: "reject", reason: null, rev: index, seq });
    }
  });
  if (model.forced) {
    seq += 1;
    decisions.push({ at: AT, by: "github:1", kind: "force_submit", reason: null, rev, seq });
  }
  if (model.escalated && !escalationDueRaw(rev, decisions, validations)) {
    decisions = decisions.filter((decision) => decision.rev === null || decision.rev <= rev - 3);
  }
  const draftSteps = stepsOf(contents[rev]);
  const draft = { body: "Body", steps: draftSteps };
  const plan: Plan = {
    approvedRev: model.approvedRev,
    cardId: cardId("card-0001"),
    currentHash: rev > 0 ? planHash(draft) : null,
    currentRev: rev,
    endedAt: null,
    handedOverRev: model.handedOverRev,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: "github:1",
    repo: null,
    revision: rev > 0 ? draft : null,
    skipReason: null,
    status: model.status,
  };
  const questions: PlanLifecycle["questions"] =
    model.question === "none"
      ? []
      : [
          {
            answer: model.question === "answered" ? "a" : null,
            answeredAt: model.question === "answered" ? AT : null,
            answeredBy: model.question === "answered" ? "github:1" : null,
            assumption: null,
            incorporatedIn: model.question === "answered" && model.incorporated ? Math.max(rev, 1) : null,
            number: 1,
            options: ["a"],
            recommended: null,
            text: "Which?",
          },
        ];
  const stepRuns: StepRun[] = Object.entries(model.runs).map(([key, modelRun]) => ({
    key,
    notes: null,
    prUrl: null,
    releases: modelRun.releases,
    reviewSession: reviewSessionOf(modelRun.status, modelRun.session),
    session: sessionFor(modelRun.session),
    status: modelRun.status,
    verdicts: modelRun.verdicts,
    version: 0,
  }));
  return {
    currentWrittenBySession: sessionFor(writers[rev] ?? null),
    decisions,
    handedSteps: model.handedOverRev === null ? [] : stepsOf(contents[model.handedOverRev]),
    plan,
    questions,
    stepRuns,
    validations,
  };
}

function escalationDueRaw(
  rev: number,
  decisions: PlanLifecycle["decisions"],
  validations: PlanLifecycle["validations"],
): boolean {
  return escalationDue({
    currentWrittenBySession: null,
    decisions,
    handedSteps: [],
    plan: {
      approvedRev: null,
      cardId: cardId("card-0001"),
      currentHash: null,
      currentRev: rev,
      endedAt: null,
      handedOverRev: null,
      id: planId("plan-0001"),
      openedAt: AT,
      openedBy: "github:1",
      repo: null,
      revision: null,
      skipReason: null,
      status: "draft",
    },
    questions: [],
    stepRuns: [],
    validations,
  });
}

interface SeededCase {
  readonly sampled: boolean;
  readonly state: PlanLifecycle;
  readonly store: SeededStore;
}

function storeDone(seeded: SeededCase, run: () => ActOutcome): boolean | null {
  if (!seeded.sampled) {
    return null;
  }
  const done = run().kind === "done";
  if (done) {
    seeded.store.seed(seeded.state);
  }
  return done;
}

function actorFor(takenBy: "person" | "router" | "judge"): Actor {
  if (takenBy === "person") {
    return OWNER;
  }
  if (takenBy === "router") {
    return ROUTER;
  }
  return JUDGE;
}

function agentForSession(session: string | null): Actor {
  return session === SESSION_B ? AGENT_B : AGENT_A;
}

describe("brain and store agreement (INV-017)", () => {
  it("has a generated fixture with varied states", () => {
    expect(FIXTURE.length).toBeGreaterThan(100);
    expect(new Set(FIXTURE.map((state) => state.status))).toEqual(new Set(["approved", "draft", "pending_approval"]));
    expect(FIXTURE.some((state) => state.handedOverRev !== null)).toBe(true);
    expect(FIXTURE.some((state) => state.question === "open")).toBe(true);
  });

  it("every to-do action is legal for its taker, acts match isLegal, and work moves match checkMoves", () => {
    const failures: string[] = [];
    let acceptedVerdicts = ZERO;
    const note = (index: number, label: string, state: PlanLifecycle): void => {
      if (failures.length < 25) {
        failures.push(
          `#${String(index)} ${label} status=${state.plan.status} rev=${String(state.plan.currentRev)} handed=${JSON.stringify(state.handedSteps.map((s) => s.key))} runs=${JSON.stringify(state.stepRuns)} q=${JSON.stringify(state.questions)} v=${JSON.stringify(state.validations)} d=${JSON.stringify(state.decisions)}`,
        );
      }
    };
    const store = new SeededStore();
    FIXTURE.forEach((model, index) => {
      const state = convert(model);
      store.seed(state);
      const seeded: SeededCase = { sampled: index % SQLITE_STRIDE === ZERO, state, store };
      if (canonical(store.readBack(state.plan.id)) !== canonical(state)) {
        note(index, "the SQLite round trip changed the state", state);
      }
      for (const action of nextActions(state)) {
        const command: PlanCommand =
          action.kind === "answer_question"
            ? { kind: "answer_question", question: action.question ?? 1 }
            : action.kind === "implement" ||
                action.kind === "review" ||
                action.kind === "rework" ||
                action.kind === "merge" ||
                action.kind === "step_failed"
              ? { kind: action.kind, stepKey: action.stepKey ?? "" }
              : { kind: action.kind };
        if (!isLegal(state, command, actorFor(action.takenBy)).ok) {
          note(index, `todo ${action.kind} not legal`, state);
        }
      }
      const planActs: { action: Parameters<typeof applyPlanAction>[1]["action"]; by: Actor; command: PlanCommand }[] = [
        { action: { kind: "submit" }, by: ROUTER, command: { kind: "submit" } },
        { action: { kind: "submit" }, by: OWNER, command: { kind: "submit" } },
        { action: { kind: "approve" }, by: OWNER, command: { kind: "approve" } },
        { action: { kind: "approve" }, by: ROUTER, command: { kind: "approve" } },
        { action: { kind: "reject" }, by: OWNER, command: { kind: "reject" } },
        { action: { kind: "hand_over" }, by: OWNER, command: { kind: "hand_over" } },
        { action: { kind: "skip", reason: "x" }, by: OWNER, command: { kind: "skip", reason: "x" } },
        { action: { kind: "close" }, by: OWNER, command: { kind: "close" } },
        { action: { kind: "close" }, by: ROUTER, command: { kind: "close" } },
        { action: { kind: "force_submit" }, by: OWNER, command: { kind: "force_submit" } },
        {
          action: { decision: "submit", kind: "decide_escalation" },
          by: OWNER,
          command: { kind: "decide_escalation" },
        },
        { action: { kind: "question", options: ["a"], text: "Which?" }, by: JUDGE, command: { kind: "question" } },
        { action: { kind: "question", options: ["a"], text: "Which?" }, by: ROUTER, command: { kind: "question" } },
        { action: { answer: "a", kind: "answer", number: 1 }, by: OWNER, command: { kind: "answer", question: 1 } },
        { action: { answer: "a", kind: "answer", number: 1 }, by: JUDGE, command: { kind: "answer", question: 1 } },
        {
          action: { concerns: "", kind: "validate", verdict: "ready" },
          by: AGENT_B,
          command: { kind: "verify" },
        },
      ];
      // Validate agreement needs an actor that is never the writer; pick per state below.
      for (const row of planActs) {
        const by =
          row.command.kind === "verify" ? (state.currentWrittenBySession === SESSION_B ? AGENT_A : AGENT_B) : row.by;
        const done = applyPlanAction(state, { action: row.action, at: AT, by }).kind === "done";
        const legal = isLegal(state, row.command, by).ok;
        const stored = storeDone(seeded, () => store.act({ action: row.action, at: AT, by, planId: state.plan.id }));
        if (done !== legal || (stored !== null && stored !== legal)) {
          note(
            index,
            `act ${row.action.kind} by ${by.kind} done=${String(done)} store=${String(stored)} legal=${String(legal)}`,
            state,
          );
        }
      }
      for (const runItem of state.stepRuns) {
        const holder = agentForSession(runItem.session);
        const other = runItem.session === SESSION_B ? AGENT_A : AGENT_B;
        const reviewer = agentForSession(runItem.reviewSession ?? other.sessionId);
        const stepActs: {
          action: Parameters<typeof applyStepAction>[1]["action"];
          by: Actor;
          command: PlanCommand;
        }[] = [
          { action: { kind: "start" }, by: AGENT_A, command: { kind: "start", stepKey: runItem.key } },
          {
            action: { kind: "submit_for_review", prUrl: "https://example.invalid/pr" },
            by: holder,
            command: { kind: "submit_for_review", stepKey: runItem.key },
          },
          { action: { kind: "review_start" }, by: other, command: { kind: "review_start", stepKey: runItem.key } },
          {
            action: { kind: "request_changes" },
            by: reviewer,
            command: { kind: "request_changes", stepKey: runItem.key },
          },
          {
            action: { kind: "request_changes" },
            by: holder,
            command: { kind: "request_changes", stepKey: runItem.key },
          },
          {
            action: { kind: "approve_review" },
            by: reviewer,
            command: { kind: "approve_review", stepKey: runItem.key },
          },
          {
            action: { kind: "approve_review" },
            by: holder,
            command: { kind: "approve_review", stepKey: runItem.key },
          },
          {
            action: { kind: "comment_review" },
            by: reviewer,
            command: { kind: "comment_review", stepKey: runItem.key },
          },
          {
            action: { kind: "comment_review" },
            by: holder,
            command: { kind: "comment_review", stepKey: runItem.key },
          },
          { action: { kind: "feedback" }, by: ROUTER, command: { kind: "feedback", stepKey: runItem.key } },
          { action: { kind: "rework" }, by: AGENT_A, command: { kind: "rework", stepKey: runItem.key } },
          { action: { kind: "merged" }, by: ROUTER, command: { kind: "merged", stepKey: runItem.key } },
          { action: { kind: "fail" }, by: holder, command: { kind: "fail", stepKey: runItem.key } },
          { action: { kind: "release" }, by: holder, command: { kind: "release", stepKey: runItem.key } },
          { action: { kind: "retry" }, by: OWNER, command: { kind: "retry", stepKey: runItem.key } },
        ];
        for (const row of stepActs) {
          const outcome = applyStepAction(state, {
            action: row.action,
            by: row.by,
            expectedVersion: runItem.version,
            key: runItem.key,
          });
          const done = outcome.kind === "done";
          const legal = isLegal(state, row.command, row.by).ok;
          const stored = storeDone(seeded, () =>
            store.stepAct({
              action: row.action,
              at: AT,
              by: row.by,
              expectedVersion: runItem.version,
              key: runItem.key,
              planId: state.plan.id,
            }),
          );
          if (stored === true && row.command.kind === "approve_review") {
            acceptedVerdicts += ONE;
          }
          if (done !== legal || (stored !== null && stored !== legal)) {
            note(
              index,
              `stepAct ${row.action.kind} on ${runItem.key} by ${row.by.kind} done=${String(done)} store=${String(stored)} legal=${String(legal)}`,
              state,
            );
          }
        }
      }
      const workMoves: {
        command: PlanCommand;
        move: Parameters<typeof checkMoves>[1][number];
        taker: "judge" | "router";
        actor: Actor;
      }[] = [
        { actor: JUDGE, command: { kind: "plan" }, move: { kind: "plan" }, taker: "judge" },
        { actor: JUDGE, command: { kind: "revise" }, move: { kind: "revise" }, taker: "judge" },
        { actor: ROUTER, command: { kind: "verify" }, move: { kind: "verify" }, taker: "router" },
      ];
      for (const def of state.handedSteps) {
        workMoves.push(
          {
            actor: ROUTER,
            command: { kind: "implement", stepKey: def.key },
            move: { kind: "implement", stepKey: def.key },
            taker: "router",
          },
          {
            actor: ROUTER,
            command: { kind: "review", stepKey: def.key },
            move: { kind: "review", stepKey: def.key },
            taker: "router",
          },
          {
            actor: JUDGE,
            command: { kind: "rework", stepKey: def.key },
            move: { kind: "rework", stepKey: def.key },
            taker: "judge",
          },
          {
            actor: JUDGE,
            command: { kind: "instruct", stepKey: def.key },
            move: { kind: "instruct", stepKey: def.key },
            taker: "judge",
          },
        );
      }
      const todo = nextActions(state);
      const unlisted = listedMoves(state).filter(
        (entry) => checkMoves(state, [entry.move], entry.taker).ok !== isTodoMove(todo, entry),
      );
      for (const entry of unlisted) {
        note(index, `move ${entry.move.kind} by ${entry.taker} disagrees with the to-do list`, state);
      }
      for (const row of workMoves) {
        const viaMoves = checkMoves(state, [row.move], row.taker).ok;
        const viaLegal = isLegal(state, row.command, row.actor).ok;
        if (viaMoves !== viaLegal) {
          note(index, `work move ${row.move.kind} moves=${String(viaMoves)} legal=${String(viaLegal)}`, state);
        }
      }
    });
    expect(failures).toEqual([]);
    expect(acceptedVerdicts, "no state accepted a review verdict from its reviewer").toBeGreaterThan(ZERO);
  }, 60_000);
});
