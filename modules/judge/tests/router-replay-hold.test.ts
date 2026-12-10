import { closeWorld, makeWorld, postPing } from "./router-world.ts";
import { expect, it } from "vitest";
import type { CardId } from "../../cards/index.ts";
import type { JudgePlans } from "../index.ts";

const FLUSH_TURNS = 20;
const FIRST_RETRY_MS = 1000;
const ONE_CALL = 1;
const TWO_CALLS = 2;
const NONE = 0;

interface Fixture {
  readonly blockReplies: () => void;
  readonly calls: () => number;
  readonly cardId: CardId;
  readonly flush: () => Promise<void>;
  readonly letReplyLand: () => Promise<void>;
  readonly notify: () => void;
  readonly ping: (text: string) => void;
  readonly replayedCards: (plans: JudgePlans) => Promise<void>;
  readonly start: () => Promise<void>;
  readonly unposted: () => number;
}

async function turns(count: number): Promise<void> {
  await Promise.resolve();
  if (count > NONE) {
    await turns(count - ONE_CALL);
  }
}

async function withFixture(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const world = makeWorld();
  try {
    await run({
      blockReplies: (): void => {
        world.postBusy = true;
      },
      calls: (): number => world.runner.calls.length,
      cardId: world.cardId,
      flush: async (): Promise<void> => turns(FLUSH_TURNS),
      letReplyLand: async (): Promise<void> => {
        world.postBusy = false;
        world.clock.advance(FIRST_RETRY_MS);
        world.clock.fireTimers();
        await turns(FLUSH_TURNS);
        await world.router.idle();
      },
      notify: (): void => {
        world.router.notify();
      },
      ping: (text): void => {
        postPing(world, text);
      },
      replayedCards: async (plans): Promise<void> => {
        const router = world.makeRouter({ plans });
        await router.start();
        await router.idle();
      },
      start: async (): Promise<void> => world.router.start(),
      unposted: (): number => world.kitchen.unpostedSessions().length,
    });
  } finally {
    closeWorld(world);
  }
}

it("starts no new session on a card while its last judgment is not posted", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withFixture(async (fixture) => {
    fixture.blockReplies();
    fixture.ping("@waiter first");
    await fixture.start();
    await fixture.flush();
    fixture.ping("@waiter second");
    fixture.notify();
    await fixture.flush();
    expect([fixture.unposted(), fixture.calls()]).toStrictEqual([ONE_CALL, ONE_CALL]);
    await fixture.letReplyLand();
    expect([fixture.unposted(), fixture.calls()]).toStrictEqual([NONE, TWO_CALLS]);
  });
});

it("tells the plan side when a card judgment has been replayed", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withFixture(async (fixture) => {
    const released: string[] = [];
    fixture.ping("@waiter first");
    await fixture.replayedCards({
      act: () => ({ kind: "refused", reason: "not used" }),
      enqueueWork: () => ({ kind: "refused", reason: "not used" }),
      loadStateForCard: () => null,
      onReplayed: (card) => {
        released.push(card);
      },
      open: () => "refused",
    });
    expect(released).toStrictEqual([fixture.cardId]);
  });
});
