import { AT, handedState, makePlan, makeState, openQuestionState, run, sessionId } from "./check-moves-fixtures.ts";
import type { Actor, LegalOutcome, PlanCommand, PlanLifecycle } from "../index.ts";
import { actorFor, checkMoves, isLegal } from "../index.ts";
import { expect, it } from "vitest";
import { userIdFromGithub } from "../../identities/index.ts";

function asJudge(): Actor {
  return actorFor("judge");
}
function asRouter(): Actor {
  return actorFor("router");
}
const AS_JUDGE = asJudge;
const AS_ROUTER = asRouter;

const ONE = 1;
const TWO = 2;
const ZERO = 0;
const JUDGE: Actor = { kind: "judge", onBehalfOf: userIdFromGithub(ONE), sessionId: sessionId("judgesession0001") };
const ROUTER: Actor = { kind: "router" };

const HOLDER: Actor = { kind: "agent", sessionId: sessionId("agentsession00001") };
function held(): PlanLifecycle {
  return handedState([run("alpha", { session: "agentsession00001", status: "in_progress", version: 3 })]);
}

function reasonOf(outcome: LegalOutcome): string {
  if (outcome.ok) {
    return "";
  }
  return outcome.reason;
}

it("plan is legal with no revision and illegal with one", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const empty = makeState({ plan: makePlan({ currentHash: null, currentRev: 0, revision: null }) });
  expect(checkMoves(empty, [{ kind: "plan" }], AS_JUDGE)).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "plan" }], AS_JUDGE).ok).toBe(false);
  expect(isLegal(empty, { kind: "plan" }, JUDGE).ok).toBe(true);
  expect(isLegal(makeState(), { kind: "plan" }, ROUTER).ok).toBe(false);
});

it("revise is legal after a reject and illegal when ready", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const rejected = makeState({
    decisions: [{ at: AT, by: "github:1", kind: "reject", reason: null, rev: 1, seq: 1 }],
  });
  expect(checkMoves(rejected, [{ kind: "revise" }], AS_JUDGE)).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "revise" }], AS_JUDGE).ok).toBe(false);
});

it("replan is legal live and illegal when closed", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "replan" }], AS_JUDGE)).toStrictEqual({ ok: true });
  const closed = makeState({ plan: makePlan({ status: "closed" }) });
  expect(checkMoves(closed, [{ kind: "replan" }], AS_JUDGE).ok).toBe(false);
});

it("replan clears the revision, questions and handed-over steps", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const asked = openQuestionState();
  const handed = handedState([run("alpha")]);
  const answerOld = checkMoves(asked, [{ kind: "replan" }, { kind: "answer", question: 1 }], AS_JUDGE);
  const answerAny = checkMoves(asked, [{ kind: "replan" }, { kind: "answer" }], AS_JUDGE);
  const reviseNew = checkMoves(makeState(), [{ kind: "replan" }, { kind: "revise" }], AS_JUDGE);
  const planNew = checkMoves(makeState(), [{ kind: "replan" }, { kind: "plan" }], AS_JUDGE);
  const instructOld = checkMoves(handed, [{ kind: "replan" }, { kind: "instruct", stepKey: "alpha" }], AS_JUDGE);
  expect([answerOld.ok, answerAny.ok, reviseNew.ok, planNew.ok, instructOld.ok]).toStrictEqual([
    false,
    false,
    false,
    true,
    false,
  ]);
});

it("instruct is legal on a step not done and illegal on done", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const pending = handedState([run("alpha")]);
  const done = handedState([run("alpha", { status: "done" })]);
  expect(checkMoves(pending, [{ kind: "instruct", stepKey: "alpha" }], AS_JUDGE)).toStrictEqual({ ok: true });
  expect(checkMoves(done, [{ kind: "instruct", stepKey: "alpha" }], AS_JUDGE).ok).toBe(false);
});

it("rework is legal on changes_requested and illegal on pending", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const changed = handedState([run("alpha", { status: "changes_requested" })]);
  const pending = handedState([run("alpha")]);
  expect(checkMoves(changed, [{ kind: "rework", stepKey: "alpha" }], AS_JUDGE)).toStrictEqual({ ok: true });
  expect(checkMoves(pending, [{ kind: "rework", stepKey: "alpha" }], AS_JUDGE).ok).toBe(false);
});

it("question and answer are legal in sequence and illegal without a question", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "question" }, { kind: "answer" }], AS_JUDGE)).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "answer" }], AS_JUDGE).ok).toBe(false);
});

it("answer then revise passes in one list", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(
    checkMoves(openQuestionState(), [{ kind: "answer", question: 1 }, { kind: "revise" }], AS_JUDGE),
  ).toStrictEqual({
    ok: true,
  });
});

it("refuses a router move sent by the judge and a judge move sent by the router", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "submit" }], AS_JUDGE).ok).toBe(false);
  expect(checkMoves(makeState(), [{ kind: "revise" }], AS_ROUTER).ok).toBe(false);
  expect(checkMoves(makeState(), [{ kind: "verify" }], AS_JUDGE).ok).toBe(false);
  expect(checkMoves(makeState(), [{ kind: "question" }], AS_ROUTER).ok).toBe(false);
});

it("one illegal move refuses the whole list", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = checkMoves(makeState(), [{ kind: "verify" }, { kind: "close" }], AS_ROUTER);
  expect(outcome.ok).toBe(false);
  expect(checkMoves(openQuestionState(), [{ kind: "answer", question: 1 }, { kind: "plan" }], AS_JUDGE).ok).toBe(false);
});

it(
  "refuses a step command with an empty pr_url or a stale expectedVersion, naming the version",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    const base: PlanCommand = {
      expectedVersion: 3,
      kind: "submit_for_review",
      prUrl: "https://example.invalid/pr",
      stepKey: "alpha",
    };
    expect(isLegal(held(), base, HOLDER)).toStrictEqual({ ok: true });
    expect(isLegal(held(), { ...base, prUrl: "" }, HOLDER).ok).toBe(false);
    const stale = isLegal(held(), { ...base, expectedVersion: TWO }, HOLDER);
    expect(stale.ok).toBe(false);
    expect(reasonOf(stale)).toContain("version 2");
  },
);

it("refuses a question without text or options and a revision that is not in force", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(isLegal(makeState(), { kind: "question", options: ["a"], text: "Which?" }, JUDGE)).toStrictEqual({
    ok: true,
  });
  expect(isLegal(makeState(), { kind: "question", options: [], text: "Which?" }, JUDGE).ok).toBe(false);
  expect(isLegal(makeState(), { kind: "question", options: ["a"], text: " " }, JUDGE).ok).toBe(false);
  const pending = makeState({ plan: makePlan({ status: "pending_approval" }) });
  const owner: Actor = { id: userIdFromGithub(ONE), kind: "owner" };
  expect(isLegal(pending, { kind: "approve", rev: ONE }, owner)).toStrictEqual({ ok: true });
  expect(isLegal(pending, { kind: "approve", rev: ZERO }, owner).ok).toBe(false);
});
