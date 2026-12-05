import type { Actor, Plan, PlanId, PlanLifecycle, PlanStepDraft, StepRun } from "../index.ts";
import { applyStepAction, isPlanId, planHash } from "../index.ts";
import { describe, expect, it } from "vitest";
import type { CardId } from "../../cards/index.ts";
import { isCardId } from "../../cards/index.ts";
import { isSessionId, userIdFromGithub } from "../../identities/index.ts";
import type { SessionId } from "../../identities/index.ts";

const AT = "2026-12-05T00:00:00.000Z";
const OWNER: Actor = { id: userIdFromGithub(1), kind: "owner" };
const ROUTER: Actor = { kind: "router" };

function sessionId(value: string): SessionId {
  if (!isSessionId(value)) {
    throw new Error("bad session id in test");
  }
  return value;
}

const AGENT: Actor = { kind: "agent", sessionId: sessionId("agentsession00001") };
const REVIEWER: Actor = { kind: "agent", sessionId: sessionId("reviewersession01") };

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

function step(key: string, dependsOn: string[] = []): PlanStepDraft {
  return { dependsOn, key, repo: null, substeps: [], title: "Step " + key };
}

function run(key: string, overrides: Partial<StepRun> = {}): StepRun {
  return {
    key,
    notes: null,
    prUrl: null,
    releases: 0,
    reviewSession: null,
    session: null,
    status: "pending",
    verdicts: 0,
    version: 0,
    ...overrides,
  };
}

function makeState(runs: StepRun[]): PlanLifecycle {
  const draft = { body: "Body", steps: [step("alpha"), step("beta", ["alpha"])] };
  const plan: Plan = {
    approvedRev: 1,
    cardId: cardId("card-0001"),
    currentHash: planHash(draft),
    currentRev: 1,
    endedAt: null,
    handedOverRev: 1,
    id: planId("plan-0001"),
    openedAt: AT,
    openedBy: "github:1",
    repo: null,
    revision: draft,
    skipReason: null,
    status: "approved",
  };
  return {
    currentWrittenBySession: null,
    decisions: [],
    handedSteps: draft.steps,
    plan,
    questions: [],
    stepRuns: runs,
    validations: [],
  };
}

function act(
  state: PlanLifecycle,
  key: string,
  action: Parameters<typeof applyStepAction>[1]["action"],
  by: Actor,
  expectedVersion?: number,
) {
  const found = state.stepRuns.find((item) => item.key === key);
  return applyStepAction(state, { action, by, expectedVersion: expectedVersion ?? found?.version ?? 0, key });
}

function doneState(outcome: ReturnType<typeof applyStepAction>): PlanLifecycle {
  if (outcome.kind !== "done") {
    throw new Error("expected done, got " + outcome.kind);
  }
  return outcome.next;
}

function runOf(state: PlanLifecycle, key: string): StepRun {
  const found = state.stepRuns.find((item) => item.key === key);
  if (found === undefined) {
    throw new Error("missing run");
  }
  return found;
}

describe("step arrows", () => {
  it("walks a step to done and then starts its dependent", () => {
    let state = makeState([run("alpha"), run("beta")]);
    expect(act(state, "beta", { kind: "start" }, AGENT).kind).toBe("refused");
    state = doneState(act(state, "alpha", { kind: "start" }, AGENT));
    expect(runOf(state, "alpha")).toMatchObject({ session: "agentsession00001", status: "in_progress", version: 1 });
    expect(act(state, "alpha", { kind: "submit_for_review", prUrl: "" }, AGENT).kind).toBe("refused");
    state = doneState(act(state, "alpha", { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" }, AGENT));
    state = doneState(act(state, "alpha", { kind: "review_start" }, REVIEWER));
    expect(runOf(state, "alpha").reviewSession).toBe("reviewersession01");
    state = doneState(act(state, "alpha", { kind: "request_changes" }, REVIEWER));
    expect(runOf(state, "alpha")).toMatchObject({ status: "changes_requested", verdicts: 1 });
    state = doneState(act(state, "alpha", { kind: "rework" }, AGENT));
    state = doneState(act(state, "alpha", { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" }, AGENT));
    state = doneState(act(state, "alpha", { kind: "review_start" }, REVIEWER));
    state = doneState(act(state, "alpha", { kind: "approve_review" }, REVIEWER));
    expect(runOf(state, "alpha")).toMatchObject({ status: "awaiting_merge", verdicts: 2 });
    expect(act(state, "alpha", { kind: "merged" }, AGENT).kind).toBe("refused");
    state = doneState(act(state, "alpha", { kind: "merged" }, ROUTER));
    expect(runOf(state, "alpha").status).toBe("done");
    state = doneState(act(state, "beta", { kind: "start" }, AGENT));
    expect(runOf(state, "beta").status).toBe("in_progress");
  });

  it("refuses a self-review", () => {
    const state = makeState([run("alpha", { session: "agentsession00001", status: "ready_for_review", version: 2 })]);
    expect(act(state, "alpha", { kind: "review_start" }, AGENT).kind).toBe("refused");
  });

  it("sends the third verdict to awaiting_merge and feedback resets verdicts", () => {
    let state = makeState([
      run("alpha", {
        reviewSession: "reviewersession01",
        session: "agentsession00001",
        status: "in_review",
        verdicts: 2,
        version: 3,
      }),
    ]);
    state = doneState(act(state, "alpha", { kind: "request_changes" }, REVIEWER));
    expect(runOf(state, "alpha")).toMatchObject({ status: "awaiting_merge", verdicts: 3 });
    state = doneState(act(state, "alpha", { kind: "feedback" }, ROUTER));
    expect(runOf(state, "alpha")).toMatchObject({ status: "changes_requested", verdicts: 0 });
    const commented = doneState(
      act(
        makeState([
          run("alpha", {
            reviewSession: "reviewersession01",
            session: "agentsession00001",
            status: "in_review",
            verdicts: 0,
            version: 1,
          }),
        ]),
        "alpha",
        { kind: "comment_review" },
        REVIEWER,
      ),
    );
    expect(runOf(commented, "alpha")).toMatchObject({ status: "awaiting_merge", verdicts: 1 });
  });

  it("counts agent releases to failed and does not count an owner release", () => {
    let state = makeState([
      run("alpha", { releases: 2, session: "agentsession00001", status: "in_progress", version: 1 }),
    ]);
    state = doneState(act(state, "alpha", { kind: "release" }, AGENT));
    expect(runOf(state, "alpha")).toMatchObject({ releases: 3, status: "failed" });
    expect(act(state, "alpha", { kind: "retry" }, AGENT).kind).toBe("refused");
    state = doneState(act(state, "alpha", { kind: "retry" }, OWNER));
    expect(runOf(state, "alpha")).toMatchObject({ releases: 0, status: "in_progress" });
    state = doneState(act(state, "alpha", { kind: "release" }, OWNER));
    expect(runOf(state, "alpha")).toMatchObject({ releases: 0, status: "pending" });
  });

  it("fails an in-progress step and refuses steps outside the handed-over revision", () => {
    const state = doneState(
      act(
        makeState([run("alpha", { session: "agentsession00001", status: "in_progress", version: 1 })]),
        "alpha",
        { kind: "fail" },
        AGENT,
      ),
    );
    expect(runOf(state, "alpha").status).toBe("failed");
    expect(act(state, "missing", { kind: "start" }, AGENT).kind).toBe("refused");
  });

  it("refuses verdicts from the implementer and any session but the reviewer", () => {
    const state = makeState([
      run("alpha", {
        reviewSession: "reviewersession01",
        session: "agentsession00001",
        status: "in_review",
        version: 3,
      }),
    ]);
    expect(act(state, "alpha", { kind: "approve_review" }, AGENT).kind).toBe("refused");
    expect(act(state, "alpha", { kind: "request_changes" }, AGENT).kind).toBe("refused");
    const approved = doneState(act(state, "alpha", { kind: "approve_review" }, REVIEWER));
    expect(runOf(approved, "alpha").status).toBe("awaiting_merge");
  });

  it("refuses submit, fail and release from a session that does not hold the step", () => {
    const state = makeState([run("alpha", { session: "agentsession00001", status: "in_progress", version: 1 })]);
    expect(
      act(state, "alpha", { kind: "submit_for_review", prUrl: "https://example.invalid/pr/1" }, REVIEWER).kind,
    ).toBe("refused");
    expect(act(state, "alpha", { kind: "fail" }, REVIEWER).kind).toBe("refused");
    expect(act(state, "alpha", { kind: "release" }, REVIEWER).kind).toBe("refused");
    const released = doneState(act(state, "alpha", { kind: "release" }, AGENT));
    expect(runOf(released, "alpha")).toMatchObject({ releases: 1, status: "pending" });
  });

  it("refuses every step move on a closed or skipped plan", () => {
    for (const status of ["closed", "skipped"] as const) {
      const base = makeState([run("alpha")]);
      const state: PlanLifecycle = {
        ...base,
        plan: { ...base.plan, endedAt: AT, skipReason: status === "skipped" ? "not needed" : null, status },
      };
      expect(act(state, "alpha", { kind: "start" }, AGENT).kind).toBe("refused");
    }
  });

  it("returns stale for a mismatched version and changes nothing", () => {
    const state = makeState([run("alpha", { version: 4 })]);
    const outcome = act(state, "alpha", { kind: "start" }, AGENT, 3);
    expect(outcome).toEqual({ kind: "stale", version: 4 });
    expect(runOf(state, "alpha")).toMatchObject({ status: "pending", version: 4 });
  });
});
