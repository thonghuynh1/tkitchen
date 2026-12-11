import type { JudgeSummaryRow, JudgeSummaryText } from "../judge-rows.ts";
import type { KitchenDb } from "./store-upgrade.ts";
import type { PlanId } from "../../../plans/index.ts";
import { isPlanId } from "../../../plans/index.ts";

type Row = Readonly<Record<string, unknown>>;

function textOf(row: Row, name: string): string {
  const value = row[name];
  if (typeof value !== "string") {
    throw new TypeError(`judge_summary column ${name} is not text`);
  }
  return value;
}

function numberOf(row: Row, name: string): number {
  const value = row[name];
  if (typeof value !== "number") {
    throw new TypeError(`judge_summary column ${name} is not a number`);
  }
  return value;
}

function readSummary(db: KitchenDb, cardKey: string): JudgeSummaryRow | null {
  const row = db
    .prepare("SELECT card_id, upto_seq, text, session_key, at FROM judge_summary WHERE card_id = ?")
    .get(cardKey);
  if (typeof row !== "object") {
    return null;
  }
  return {
    at: textOf(row, "at"),
    cardKey: textOf(row, "card_id"),
    sessionKey: textOf(row, "session_key"),
    text: textOf(row, "text"),
    uptoSeq: numberOf(row, "upto_seq"),
  };
}

function writeSummary(db: KitchenDb, summary: Readonly<JudgeSummaryRow>): void {
  db.prepare(
    "INSERT INTO judge_summary (card_id, upto_seq, text, session_key, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(card_id) DO UPDATE SET upto_seq = excluded.upto_seq, text = excluded.text, session_key = excluded.session_key, at = excluded.at WHERE excluded.upto_seq >= judge_summary.upto_seq",
  ).run(summary.cardKey, summary.uptoSeq, summary.text, summary.sessionKey, summary.at);
}

function planIdOf(raw: string | null): PlanId | null {
  if (raw !== null && isPlanId(raw)) {
    return raw;
  }
  return null;
}

function summaryColumns(summary: Readonly<JudgeSummaryText> | null): [string | null, number | null] {
  if (summary === null) {
    return [null, null];
  }
  return [summary.text, summary.uptoSeq];
}

interface AppliedSession {
  readonly movesJson: string;
  readonly now: string;
  readonly planId?: PlanId | null;
  readonly sessionFile: string | null;
  readonly summary?: JudgeSummaryText | null;
  readonly tokens: number | null;
}

function markSessionApplied(db: KitchenDb, sessionKey: string, applied: Readonly<AppliedSession>): void {
  const [summary, summaryUptoSeq] = summaryColumns(applied.summary ?? null);
  db.prepare(
    "UPDATE judge_session SET status = 'applied', moves = ?, tokens = ?, session_file = ?, ended_at = ?, summary = ?, summary_upto_seq = ?, plan_id = ? WHERE id = ?",
  ).run(
    applied.movesJson,
    applied.tokens,
    applied.sessionFile,
    applied.now,
    summary,
    summaryUptoSeq,
    applied.planId ?? null,
    sessionKey,
  );
}

export { markSessionApplied, planIdOf, readSummary, writeSummary };
