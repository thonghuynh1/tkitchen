import { AT, handedState, makeState, run } from "./check-moves-fixtures.ts";
import { actorFor, checkMoves } from "../index.ts";
import { expect, it } from "vitest";

function asRouter(): ReturnType<typeof actorFor> {
  return actorFor("router");
}
const AS_ROUTER = asRouter;

it("verify requests work and does not stand in for its verdict", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(checkMoves(makeState(), [{ kind: "verify" }], AS_ROUTER)).toStrictEqual({ ok: true });
  expect(checkMoves(makeState(), [{ kind: "verify" }, { kind: "submit" }], AS_ROUTER).ok).toBe(false);
});

it("implement does not stand in for the work it requests", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const pending = handedState([run("alpha")]);
  expect(
    checkMoves(
      pending,
      [
        { kind: "implement", stepKey: "alpha" },
        { kind: "review", stepKey: "alpha" },
      ],
      AS_ROUTER,
    ).ok,
  ).toBe(false);
});

it("review does not stand in for the work it requests", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const ready = handedState([run("alpha", { status: "ready_for_review" })]);
  expect(
    checkMoves(
      ready,
      [
        { kind: "review", stepKey: "alpha" },
        { kind: "merged", stepKey: "alpha" },
      ],
      AS_ROUTER,
    ).ok,
  ).toBe(false);
});

it("validation blocks verify and is required for submit", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const validated = makeState({
    validations: [{ at: AT, findings: [], rev: 1, session: "othersession0001", verdict: "ready" }],
  });
  expect(checkMoves(validated, [{ kind: "verify" }], AS_ROUTER).ok).toBe(false);
  expect(checkMoves(validated, [{ kind: "submit" }], AS_ROUTER)).toStrictEqual({ ok: true });
  const unvalidated = checkMoves(makeState(), [{ kind: "submit" }], AS_ROUTER);
  expect(unvalidated.ok).toBe(false);
});

it("implement is legal on a settled pending step and illegal unsettled", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const settled = handedState([run("alpha"), run("beta")]);
  expect(checkMoves(settled, [{ kind: "implement", stepKey: "alpha" }], AS_ROUTER)).toStrictEqual({ ok: true });
  expect(checkMoves(settled, [{ kind: "implement", stepKey: "beta" }], AS_ROUTER).ok).toBe(false);
});

it("review is legal for a step ready for review but not a pending step", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const ready = handedState([run("alpha", { status: "ready_for_review" })]);
  const pending = handedState([run("alpha")]);
  expect(checkMoves(ready, [{ kind: "review", stepKey: "alpha" }], AS_ROUTER)).toStrictEqual({ ok: true });
  expect(checkMoves(pending, [{ kind: "review", stepKey: "alpha" }], AS_ROUTER).ok).toBe(false);
});

it("merged is legal for a step awaiting merge but not a pending step", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const awaiting = handedState([run("alpha", { status: "awaiting_merge" })]);
  const pending = handedState([run("alpha")]);
  expect(checkMoves(awaiting, [{ kind: "merged", stepKey: "alpha" }], AS_ROUTER)).toStrictEqual({ ok: true });
  expect(checkMoves(pending, [{ kind: "merged", stepKey: "alpha" }], AS_ROUTER).ok).toBe(false);
});

it("close is legal once all steps are done but not while a step is pending", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const done = handedState([run("alpha", { status: "done" }), run("beta", { status: "done" })]);
  const pending = handedState([run("alpha")]);
  expect(checkMoves(done, [{ kind: "close" }], AS_ROUTER)).toStrictEqual({ ok: true });
  expect(checkMoves(pending, [{ kind: "close" }], AS_ROUTER).ok).toBe(false);
});
