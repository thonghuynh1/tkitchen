import {
  AT,
  CARD,
  ENTRY,
  ONE,
  ZERO,
  makeRouterHarness,
  runToIdle,
  seedPing,
  withStores,
} from "./plan-moves-outbox-helpers.ts";
import type { JudgeSummary } from "../index.ts";
import { ProcessCrash } from "../../platform/index.ts";
import { expect } from "vitest";

const DRAFT_TOKENS = 42;

interface SummaryReplaySnapshot {
  readonly afterCrash: JudgeSummary | null;
  readonly afterReplay: JudgeSummary | null;
  readonly postedReplies: number;
  readonly unpostedAfterReplay: number;
}

async function runCrashSummaryReplay(summary: string | null): Promise<SummaryReplaySnapshot> {
  let snapshot: SummaryReplaySnapshot = {
    afterCrash: null,
    afterReplay: null,
    postedReplies: ZERO,
    unpostedAfterReplay: ZERO,
  };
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
      summary,
      tokens: DRAFT_TOKENS,
    });
    await expect(runToIdle(harness)).rejects.toThrow(ProcessCrash);
    const afterCrash = kitchen.lastSummary(CARD);
    await runToIdle(harness);
    snapshot = {
      afterCrash,
      afterReplay: kitchen.lastSummary(CARD),
      postedReplies: harness.postedReplies.size,
      unpostedAfterReplay: kitchen.unpostedSessions().length,
    };
  });
  return snapshot;
}

interface SummaryReplayCase {
  readonly expected: SummaryReplaySnapshot;
  readonly name: string;
  readonly summary: string | null;
}

const SUMMARY_REPLAY_CASES: readonly SummaryReplayCase[] = [
  {
    expected: {
      afterCrash: null,
      afterReplay: { text: "captured before crash", uptoSeq: ONE },
      postedReplies: ONE,
      unpostedAfterReplay: ZERO,
    },
    name: "crash after commit: restart replay writes judge_summary from the stored summary and upto_seq, once",
    summary: "captured before crash",
  },
  {
    expected: { afterCrash: null, afterReplay: null, postedReplies: ONE, unpostedAfterReplay: ZERO },
    name: "old outbox row without summary replays as before",
    summary: null,
  },
];

export { SUMMARY_REPLAY_CASES, runCrashSummaryReplay };
