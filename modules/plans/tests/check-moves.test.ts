import { AT, handedState, makePlan, makeState, openQuestionState, run, sessionId } from "./check-moves-fixtures.ts";
import type { Actor, LegalOutcome, PlanCommand, PlanLifecycle } from "../index.ts";
import { checkMoves, isLegal } from "../index.ts";
import { expect, it } from "vitest";
import { userIdFromGithub } from "../../identities/index.ts";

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
  expect(checkMoves(empty, [{ kind: "plan" }], "judge")).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "plan" }], "judge").ok).toBe(false);
  expect(isLegal(empty, { kind: "plan" }, JUDGE).ok).toBe(true);
  expect(isLegal(makeState(), { kind: "plan" }, ROUTER).ok).toBe(false);
});

it("revise is legal after a reject and illegal when ready", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const rejected = makeState({
    decisions: [{ at: AT, by: "github:1", kind: "reject", reason: null, rev: 1, seq: 1 }],
  });
  expect(checkMoves(rejected, [{ kind: "revise" }], "judge")).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "revise" }], "judge").ok).toBe(false);
});

it("replan is legal live and illegal when closed", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "replan" }], "judge")).toStrictEqual({ ok: true });
  const closed = makeState({ plan: makePlan({ status: "closed" }) });
  expect(checkMoves(closed, [{ kind: "replan" }], "judge").ok).toBe(false);
});

it("replan clears the revision, questions and handed-over steps", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const asked = openQuestionState();
  const handed = handedState([run("alpha")]);
  const answerOld = checkMoves(asked, [{ kind: "replan" }, { kind: "answer", question: 1 }], "judge");
  const answerAny = checkMoves(asked, [{ kind: "replan" }, { kind: "answer" }], "judge");
  const reviseNew = checkMoves(makeState(), [{ kind: "replan" }, { kind: "revise" }], "judge");
  const planNew = checkMoves(makeState(), [{ kind: "replan" }, { kind: "plan" }], "judge");
  const instructOld = checkMoves(handed, [{ kind: "replan" }, { kind: "instruct", stepKey: "alpha" }], "judge");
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
  expect(checkMoves(pending, [{ kind: "instruct", stepKey: "alpha" }], "judge")).toStrictEqual({ ok: true });
  expect(checkMoves(done, [{ kind: "instruct", stepKey: "alpha" }], "judge").ok).toBe(false);
});

it("rework is legal on changes_requested and illegal on pending", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const changed = handedState([run("alpha", { status: "changes_requested" })]);
  const pending = handedState([run("alpha")]);
  expect(checkMoves(changed, [{ kind: "rework", stepKey: "alpha" }], "judge")).toStrictEqual({ ok: true });
  expect(checkMoves(pending, [{ kind: "rework", stepKey: "alpha" }], "judge").ok).toBe(false);
});

it("question and answer are legal in sequence and illegal without a question", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "question" }, { kind: "answer" }], "judge")).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "answer" }], "judge").ok).toBe(false);
});

it("answer then revise passes in one list", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(openQuestionState(), [{ kind: "answer", question: 1 }, { kind: "revise" }], "judge")).toStrictEqual(
    {
      ok: true,
    },
  );
});

it("refuses a router move sent by the judge and a judge move sent by the router", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "submit" }], "judge").ok).toBe(false);
  expect(checkMoves(makeState(), [{ kind: "revise" }], "router").ok).toBe(false);
  expect(checkMoves(makeState(), [{ kind: "verify" }], "judge").ok).toBe(false);
  expect(checkMoves(makeState(), [{ kind: "question" }], "router").ok).toBe(false);
});

it("one illegal move refuses the whole list", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = checkMoves(makeState(), [{ kind: "verify" }, { kind: "close" }], "router");
  expect(outcome.ok).toBe(false);
  expect(checkMoves(openQuestionState(), [{ kind: "answer", question: 1 }, { kind: "plan" }], "judge").ok).toBe(false);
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
