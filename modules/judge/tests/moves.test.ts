import { describe, expect, it } from "vitest";
import type { PlanState } from "../../plans/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { isPlanId } from "../../plans/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";
import { validateMoves } from "../index.ts";

const TOP_LEVEL = 0;
const OWNER_NUM = 1;
const MEMBER_NUM = 2;
const PING_A = 4;
const PING_B = 7;
const OWNER = userIdFromGithub(OWNER_NUM);
const MEMBER = userIdFromGithub(MEMBER_NUM);
const AT = "2026-12-08T00:00:00.000Z";

const CARD_ID = "card-moves-0001";
const PLAN_ID = "plan-moves-0001";

function openPlanState(): PlanState {
  if (!isCardId(CARD_ID) || !isPlanId(PLAN_ID)) {
    throw new Error("bad test ids");
  }
  const store = new SqlitePlanStore(":memory:");
  try {
    store.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD_ID, id: PLAN_ID, repo: null });
    const state = store.loadState(PLAN_ID);
    if (state === null) {
      throw new Error("failed to load open plan state");
    }
    return state;
  } finally {
    store.close();
  }
}

describe("validateMoves", () => {
  it("validateMoves needs one move per ping", () => {
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "escalate", to: 7, reason: "need a human" },
        ],
        [4, 7],
      ).ok,
    ).toBe(true);
    expect(validateMoves([{ kind: "reply", to: 4, text: "a" }], [4, 7]).ok).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 4, text: "b" },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 9, text: "b" },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 7, text: "   " },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
    expect(
      validateMoves(
        [
          { kind: "reply", to: 4, text: "a" },
          { kind: "reply", to: 7, text: "x".repeat(8001) },
        ],
        [4, 7],
      ).ok,
    ).toBe(false);
  });
});

it("plan naming a member's ping refused", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = validateMoves(
    [
      { kind: "reply", text: "On it.", to: PING_A },
      { brief: "Change it", kind: "plan", to: PING_A },
    ],
    [PING_A],
    { ownerId: OWNER, pingAuthors: new Map([[PING_A, MEMBER]]), planState: null },
  );
  expect(outcome.ok).toBe(false);
  expect(JSON.stringify(outcome)).toContain(String(PING_A));
});

it("plan naming the owner's ping accepted", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = validateMoves(
    [
      { kind: "reply", text: "Opening a plan.", to: PING_A },
      { brief: "Change it", kind: "plan", to: PING_A },
    ],
    [PING_A],
    { ownerId: OWNER, pingAuthors: new Map([[PING_A, OWNER]]), planState: null },
  );
  expect(outcome).toStrictEqual({ ok: true });
});

it("mixed batch: owner plan + member reply accepted, member plan refused", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const pingAuthors = new Map<number, string>([
    [PING_A, OWNER],
    [PING_B, MEMBER],
  ]);
  const accepted = validateMoves(
    [
      { kind: "reply", text: "Opening a plan.", to: PING_A },
      { kind: "reply", text: "Here is the answer.", to: PING_B },
      { brief: "Owner change", kind: "plan", to: PING_A },
    ],
    [PING_A, PING_B],
    { ownerId: OWNER, pingAuthors, planState: null },
  );
  const refused = validateMoves(
    [
      { kind: "reply", text: "Noted.", to: PING_A },
      { kind: "reply", text: "Opening a plan.", to: PING_B },
      { brief: "Member change", kind: "plan", to: PING_B },
    ],
    [PING_A, PING_B],
    { ownerId: OWNER, pingAuthors, planState: null },
  );
  expect(accepted).toStrictEqual({ ok: true });
  expect(refused.ok).toBe(false);
  expect(JSON.stringify(refused)).toContain(String(PING_B));
});

it("replacement plan on an open plan with no `to` accepted", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = validateMoves(
    [
      { kind: "reply", text: "Retrying planner.", to: TOP_LEVEL },
      { brief: "Replacement planner", kind: "plan" },
    ],
    [],
    { ownerId: OWNER, pingAuthors: new Map(), planState: openPlanState() },
  );
  expect(outcome).toStrictEqual({ ok: true });
});

it("unpause from a member's ping refused", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = validateMoves(
    [
      { kind: "reply", text: "Retrying.", to: PING_A },
      { kind: "unpause", to: PING_A },
    ],
    [PING_A],
    { hasActivePause: true, ownerId: OWNER, pingAuthors: new Map([[PING_A, MEMBER]]), planState: openPlanState() },
  );
  expect(outcome.ok).toBe(false);
  expect(JSON.stringify(outcome)).toContain("only the host owner can unpause");
});

it("unpause with no pause refused", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const outcome = validateMoves(
    [
      { kind: "reply", text: "Retrying.", to: PING_A },
      { kind: "unpause", to: PING_A },
    ],
    [PING_A],
    { hasActivePause: false, ownerId: OWNER, pingAuthors: new Map([[PING_A, OWNER]]), planState: openPlanState() },
  );
  expect(outcome.ok).toBe(false);
  expect(JSON.stringify(outcome)).toContain("active work pause");
});

it("unpause from owner's ping accepted when a pause exists", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const withPlan = validateMoves(
    [
      { kind: "reply", text: "Unpausing now.", to: PING_A },
      { kind: "unpause", to: PING_A },
    ],
    [PING_A],
    { hasActivePause: true, ownerId: OWNER, pingAuthors: new Map([[PING_A, OWNER]]), planState: openPlanState() },
  );
  expect(withPlan).toStrictEqual({ ok: true });
  const withoutPlan = validateMoves(
    [
      { kind: "reply", text: "Unpausing host.", to: PING_A },
      { kind: "unpause", to: PING_A },
    ],
    [PING_A],
    { hasActivePause: true, ownerId: OWNER, pingAuthors: new Map([[PING_A, OWNER]]), planState: null },
  );
  expect(withoutPlan).toStrictEqual({ ok: true });
});
