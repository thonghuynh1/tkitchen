import type { JudgeChatEntry, JudgeMove, JudgePlans, JudgeReplies, JudgeRunner } from "../index.ts";
import { JudgeRouter, validateMoves } from "../index.ts";
import { expect, it } from "vitest";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import { KitchenStore } from "../../triggers/adapters.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { SqlitePlanStore } from "../../plans/adapters.ts";
import { isCardId } from "../../cards/index.ts";
import { runFinishedTrigger } from "../../triggers/index.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const ZERO = 0;
const ONE = 1;
const MIN_REPLAY_WAKES = 2;
const CLOCK_STEP_MS = 1000;
const ID_PAD_LEN = 8;
const CONTEXT_WINDOW = 128_000;
const DRAFT_TOKENS = 42;
const RETRY_TOKENS = 12;
const AT = "2026-12-08T00:00:00.000Z";
const CAPS = { maxParallel: 2, maxPerHour: 10, timeoutMs: 60_000 };
const timersBuiltin = process.getBuiltinModule("node:timers/promises");

type ReplyPostInput = JudgeReplies["post"] extends (input: infer Input) => unknown ? Readonly<Input> : never;

function parseId<TId extends string>(raw: string, check: (value: string) => value is TId): TId {
  if (!check(raw)) {
    throw new Error(`bad id: ${raw}`);
  }
  return raw;
}

const OWNER = userIdFromGithub(ONE);
const CARD = parseId("card-plan-outbox-01", isCardId);
const PLAN = parseId("plan-outbox-0001", isPlanId);
const ENTRY = "entry-ping-000001";
const PING_KEY = "ping-plan-outbox-01";
const WORK = parseId("work-disp-000001", isWorkId);
const RUN = parseId("run-disp-0000001", isRunId);

function makeRuntimePorts(): {
  readonly clock: { readonly now: () => Date };
  readonly ids: { readonly next: () => string };
  readonly scheduler: { readonly sleep: (ms: number) => Promise<void> };
} {
  let ms = Date.parse(AT);
  let seq = ZERO;
  return {
    clock: {
      now: (): Date => {
        ms += CLOCK_STEP_MS;
        return new Date(ms);
      },
    },
    ids: {
      next: (): string => {
        seq += ONE;
        return `judgesession${String(seq).padStart(ID_PAD_LEN, "0")}`;
      },
    },
    scheduler: {
      sleep: async (delayMs: number): Promise<void> => {
        await timersBuiltin.setTimeout(delayMs, null, { ref: false });
      },
    },
  };
}

function makePlansPort(store: Readonly<SqlitePlanStore>, onWorkQueued: () => void): JudgePlans {
  return {
    act: (input) => store.act(input),
    enqueueWork: (input) => store.enqueueWork(input),
    loadStateForCard: (cardKey) => {
      if (!isCardId(cardKey)) {
        return null;
      }
      const open = store.openPlanFor(cardKey);
      if (open === null) {
        return null;
      }
      return store.loadState(open.id);
    },
    onWorkQueued,
  };
}

function makeRunner(moves: readonly JudgeMove[], tokens: number): JudgeRunner {
  return {
    check: async () => {
      await Promise.resolve();
      return { contextWindow: CONTEXT_WINDOW, model: "fake/model", ready: true };
    },
    run: async () => {
      await Promise.resolve();
      return { moves: [...moves], ok: true, sessionFile: null, tokens };
    },
  };
}

async function withStores(
  run: (kitchen: Readonly<KitchenStore>, plans: Readonly<SqlitePlanStore>) => Promise<void> | void,
): Promise<void> {
  const kitchen = new KitchenStore(":memory:");
  const plans = new SqlitePlanStore(":memory:");
  plans.open({ at: AT, by: { id: OWNER, kind: "owner" }, cardId: CARD, id: PLAN, repo: null });
  try {
    await run(kitchen, plans);
  } finally {
    plans.close();
    kitchen.close();
  }
}

interface HarnessConfig {
  readonly chatEntries: readonly Readonly<JudgeChatEntry>[];
  readonly crashFirstPost: boolean;
  readonly moves: readonly JudgeMove[];
  readonly tokens: number;
}

interface RouterHarness {
  readonly build: () => JudgeRouter;
  readonly postedReplies: Map<string, string>;
  readonly wakeCount: () => number;
}

function makeRouterHarness(
  kitchen: Readonly<KitchenStore>,
  plans: Readonly<SqlitePlanStore>,
  config: Readonly<HarnessConfig>,
): RouterHarness {
  const postedReplies = new Map<string, string>();
  let wakes = ZERO;
  let shouldCrash = config.crashFirstPost;
  const runner = makeRunner(config.moves, config.tokens);
  function noop(): void {
    wakes += ZERO;
  }
  return {
    build: (): JudgeRouter =>
      new JudgeRouter({
        ...makeRuntimePorts(),
        caps: CAPS,
        cards: { isLive: (): boolean => true },
        chat: { lines: (): JudgeChatEntry[] => config.chatEntries.map((entry) => ({ ...entry })) },
        guide: "Be helpful.",
        labels: { setAnswer: noop },
        owner: { login: (): string => "owner" },
        pingIdFor: (): string => PING_KEY,
        plans: makePlansPort(plans, () => {
          wakes += ONE;
        }),
        replies: {
          post: (input: ReplyPostInput): "posted" => {
            if (shouldCrash) {
              shouldCrash = false;
              throw new ProcessCrash("simulated crash after judge_session commit");
            }
            postedReplies.set(input.id, input.text);
            return "posted";
          },
        },
        runner,
        store: kitchen,
      }),
    postedReplies,
    wakeCount: (): number => wakes,
  };
}

async function runToIdle(harness: Readonly<RouterHarness>): Promise<void> {
  const router = harness.build();
  await router.start();
  await router.idle();
}

function seedPing(kitchen: Readonly<KitchenStore>): void {
  kitchen.insertEvent({
    actor: OWNER,
    addressed: "direct",
    at: AT,
    channel: null,
    human: true,
    id: PING_KEY,
    machine: "host-a",
    meta: { cardId: CARD, entryId: ENTRY, seq: ONE },
    source: "board",
    text: "@waiter draft a plan",
    threads: [`board:${CARD}`],
    url: null,
  });
}

function seedDispatcherHandback(kitchen: Readonly<KitchenStore>): void {
  const trigger = runFinishedTrigger({
    at: AT,
    cardId: CARD,
    concern: "planner hit ambiguity",
    machine: "host-a",
    outcome: "concern",
    planId: PLAN,
    role: "planner",
    runId: RUN,
    stepKey: null,
    workId: WORK,
  });
  kitchen.insertEvent(trigger);
  kitchen.insertDisposition({
    at: AT,
    consumer: "router",
    eventId: trigger.id,
    filtered: false,
    handbacks: [],
    meta: { noteEntryId: null, planId: PLAN, role: "planner", runId: RUN, runOutcome: "concern" },
    outcome: "handed_to_judge",
    outcomeEventId: null,
    policyVersion: ONE,
    ruleId: "plan-router-v1",
    thread: `board:${CARD}`,
  });
}

it("validates judge plan moves via checkMoves and rejects illegal ones", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores((_kitchen, plans) => {
    const state = plans.loadState(PLAN);
    expect(state).not.toBeNull();
    expect([
      validateMoves(
        [
          { kind: "reply", text: "Starting a plan draft.", to: ONE },
          { brief: "Draft the slice 5 plan", kind: "plan" },
        ],
        [ONE],
        state,
      ),
      validateMoves([{ kind: "reply", text: "Revising.", to: ONE }, { kind: "revise" }], [ONE], state).ok,
      validateMoves([{ kind: "reply", text: "Planning.", to: ONE }, { kind: "plan" }], [ONE], null).ok,
    ]).toStrictEqual([{ ok: true }, false, false]);
  });
});

it(
  "replays committed plan moves idempotently after a crash between commit and replay",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await withStores(async (kitchen, plans) => {
      seedPing(kitchen);
      const harness = makeRouterHarness(kitchen, plans, {
        chatEntries: [
          { at: AT, authorLogin: "owner", entryId: ENTRY, replyToId: null, seq: ONE, text: "@waiter draft a plan" },
        ],
        crashFirstPost: true,
        moves: [
          { kind: "reply", text: "Drafting plan now.", to: ONE },
          { brief: "Write plan rev 1", kind: "plan" },
        ],
        tokens: DRAFT_TOKENS,
      });
      await expect(runToIdle(harness)).rejects.toThrow(ProcessCrash);
      expect([
        kitchen.unpostedSessions().length,
        plans.listWork(PLAN).length,
        harness.postedReplies.size,
      ]).toStrictEqual([ONE, ONE, ZERO]);
      await runToIdle(harness);
      expect([
        kitchen.unpostedSessions().length,
        plans.listWork(PLAN).map((item) => item.role),
        harness.postedReplies.size,
        harness.wakeCount() >= MIN_REPLAY_WAKES,
      ]).toStrictEqual([ZERO, ["planner"], ONE, true]);
    });
  },
);

it("handles a dispatcher trigger handed to the judge without chat pings", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await withStores(async (kitchen, plans) => {
    seedDispatcherHandback(kitchen);
    const harness = makeRouterHarness(kitchen, plans, {
      chatEntries: [],
      crashFirstPost: false,
      moves: [
        { kind: "reply", text: "Retrying planner after concern.", to: ZERO },
        { brief: "Clarify scope and retry", kind: "plan" },
      ],
      tokens: RETRY_TOKENS,
    });
    await runToIdle(harness);
    expect([
      plans.listWork(PLAN).length,
      harness.postedReplies.size,
      harness.wakeCount(),
      kitchen.listDispositions({ consumer: "judge" }).length,
      kitchen.eligibleDispatcherTriggers().length,
    ]).toStrictEqual([ONE, ONE, ONE, ONE, ZERO]);
  });
});
