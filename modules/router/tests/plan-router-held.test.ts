import { CARD, PLAN, saveInitialDraft, withRouterEnv } from "./plan-router-fixture.ts";
import { expect, it, vi } from "vitest";
import { PlanRouter } from "../index.ts";

const AT = "2026-12-08T00:00:00.000Z";
const VERIFIER_ROW = { role: "verifier", stepKey: null };

it("runs no mechanical transition on a held card until it is released", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withRouterEnv((env) => {
    const held = new Set([CARD]);
    const router = new PlanRouter({
      clock: { now: (): Date => new Date(AT) },
      isHeld: (cardId): boolean => held.has(cardId),
      notes: { post: vi.fn<() => void>() },
      plans: env.plans,
      scheduler: { sleep: vi.fn<() => Promise<void>>() },
      triggers: env.kitchen,
      wakeDispatcher: vi.fn<() => void>(),
      wakeJudge: vi.fn<() => void>(),
    });
    saveInitialDraft(env);
    expect(router.onPlanWrite(PLAN).queued).toStrictEqual([]);
    held.clear();
    expect(router.onCardReleased(CARD).queued).toStrictEqual([VERIFIER_ROW]);
  });
});
