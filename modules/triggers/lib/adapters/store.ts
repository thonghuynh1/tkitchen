import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isBusyError } from "./busy.ts";
import type { BoardTrigger, DispatcherTrigger, GitTrigger, Trigger, TriggerBySource } from "../trigger.ts";
import { isPlanId, isRunId } from "../../../plans/index.ts";
import { parseTriggerMeta } from "../trigger.ts";
import type { Disposition, JudgeDisposition, NoticeDisposition, RouterDisposition } from "../disposition.ts";
import type { JudgeSessionRow, PingAnswerRow } from "../judge-rows.ts";
import type { BranchState } from "../../../branches/index.ts";
import type { RoundStatus } from "../contract.ts";

type Row = Record<string, unknown>;
type ReadonlyDisposition<T = Disposition> = T extends Disposition
  ? Omit<Readonly<T>, "handbacks" | "meta"> & {
      readonly handbacks: readonly string[];
      readonly meta: Readonly<T["meta"]>;
    }
  : never;
const JUDGE_SCHEMA_VERSION = 2;
const DEFAULT_BUSY_TIMEOUT_MS = 5000;
const INT32_BYTES = 4;
const BUSY_WAIT_MS = 25;
const BUSY_ATTEMPTS = 200;
const SINGLE_ATTEMPT = 1;
function busyAttemptsFor(retryBusy: boolean): number {
  if (retryBusy) {
    return BUSY_ATTEMPTS;
  }
  return SINGLE_ATTEMPT;
}
function waitBriefly(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(INT32_BYTES)), 0, 0, ms);
}
function rows(v: unknown): Row[] {
  return Array.isArray(v) ? v.filter((r): r is Row => typeof r === "object" && r !== null) : [];
}
function textCol(row: Row, name: string): string {
  const v = row[name];
  if (typeof v !== "string") throw new Error("column " + name + " is not text");
  return v;
}
function textOrNull(row: Row, name: string): string | null {
  const v = row[name];
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new Error("column " + name + " is not text");
  return v;
}
function intCol(row: Row, name: string): number {
  const v = row[name];
  if (typeof v !== "number") throw new Error("column " + name + " is not a number");
  return v;
}
function intOrNull(row: Row, name: string): number | null {
  const v = row[name];
  if (v === null || v === undefined) return null;
  if (typeof v !== "number") throw new Error("column " + name + " is not a number");
  return v;
}
function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}
function parseStringArray(text: string): string[] {
  const v = parseJson(text);
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new TypeError("expected a JSON string array");
  }
  return v.filter((x): x is string => typeof x === "string");
}
function readTrigger(r: Row): Trigger {
  const source = textCol(r, "source");
  const fields = {
    id: textCol(r, "id"),
    threads: parseStringArray(textCol(r, "threads")),
    actor: textCol(r, "actor"),
    human: intCol(r, "human") !== 0,
    addressed: textOrNull(r, "addressed"),
    at: textCol(r, "at"),
    text: textOrNull(r, "text"),
    channel: textOrNull(r, "channel"),
    url: textOrNull(r, "url"),
    machine: textCol(r, "machine"),
  };
  const metaText = textCol(r, "meta");
  if (source === "git") {
    return { ...fields, source, meta: parseTriggerMeta("git", metaText) };
  }
  if (source === "board") {
    return { ...fields, source, meta: parseTriggerMeta("board", metaText) };
  }
  if (source === "dispatcher") {
    return { ...fields, meta: parseTriggerMeta("dispatcher", metaText), source };
  }
  throw new Error("bad event source");
}

const DDL = [
  "CREATE TABLE event (id TEXT PRIMARY KEY, seq INTEGER NOT NULL UNIQUE, source TEXT NOT NULL, threads TEXT NOT NULL, actor TEXT NOT NULL, human INTEGER NOT NULL, addressed TEXT, at TEXT NOT NULL, text TEXT, channel TEXT, url TEXT, machine TEXT NOT NULL, meta TEXT NOT NULL)",
  "CREATE TABLE disposition (event_id TEXT NOT NULL REFERENCES event(id), thread TEXT NOT NULL, consumer TEXT NOT NULL, filtered INTEGER NOT NULL, outcome TEXT NOT NULL, outcome_event_id TEXT, rule_id TEXT NOT NULL, policy_version INTEGER NOT NULL, handbacks TEXT NOT NULL DEFAULT '[]', at TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '{}', PRIMARY KEY (event_id, thread, consumer))",
  "CREATE TABLE repo_heads (repo TEXT NOT NULL, branch TEXT NOT NULL, oid TEXT NOT NULL, seen_at TEXT NOT NULL, PRIMARY KEY (repo, branch))",
  "CREATE TABLE branch_state (repo TEXT NOT NULL, branch TEXT NOT NULL, base TEXT, base_evidence TEXT, head_oid TEXT NOT NULL, base_oid TEXT, behind_by INTEGER, status TEXT NOT NULL CHECK (status IN ('up_to_date','behind','needs_base','ambiguous')), since TEXT NOT NULL, last_event_id TEXT, PRIMARY KEY (repo, branch))",
  "CREATE TABLE round_status (repo TEXT PRIMARY KEY, last_complete_at TEXT, last_error TEXT)",
];

const JUDGE_DDL = [
  "CREATE TABLE judge_hold (card_id TEXT PRIMARY KEY, token TEXT NOT NULL, started_at TEXT NOT NULL)",
  "CREATE TABLE judge_session (id TEXT PRIMARY KEY, card_id TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('running','applied','failed')), moves TEXT, failure TEXT, session_file TEXT, tokens INTEGER, started_at TEXT NOT NULL, deadline_at TEXT NOT NULL, ended_at TEXT, post_result TEXT CHECK (post_result IN ('posted','suppressed')), posted_at TEXT)",
  "CREATE TABLE ping_answer (trigger_id TEXT PRIMARY KEY REFERENCES event(id), card_id TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('judging','judged','not_answered')), session_id TEXT, reason TEXT)",
];

export class KitchenStore {
  private db: DatabaseSync;
  private readonly busyTimeoutMs: number;
  private readonly busyAttempts: number;
  private readonly now: (() => string) | null;
  constructor(
    dbPath: string,
    options: { busyTimeoutMs?: number; retryBusy?: boolean; upgradeBusyMs?: number } = {},
    now: (() => string) | null = null,
  ) {
    this.now = now;
    const { busyTimeoutMs = DEFAULT_BUSY_TIMEOUT_MS, retryBusy = true } = options;
    this.busyTimeoutMs = busyTimeoutMs;
    this.busyAttempts = busyAttemptsFor(retryBusy);
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.openWithin(options.upgradeBusyMs);
  }
  private openWithin(upgradeBusyMs: number | undefined): void {
    try {
      this.db.exec(`PRAGMA busy_timeout = ${String(upgradeBusyMs ?? this.busyTimeoutMs)}`);
      this.enableWal();
      this.upgrade();
    } catch (error) {
      this.db.close();
      throw error;
    }
    this.db.exec(`PRAGMA busy_timeout = ${String(this.busyTimeoutMs)}`);
  }
  private upgrade(): void {
    if (this.userVersion() >= JUDGE_SCHEMA_VERSION) return;
    const attempts = this.busyAttempts;
    for (let attempt = 1; ; attempt += 1) {
      let began = false;
      try {
        this.db.exec("BEGIN IMMEDIATE");
        began = true;
        const version = this.userVersion();
        if (version === 0) {
          for (const stmt of DDL) this.db.exec(stmt);
          for (const stmt of JUDGE_DDL) this.db.exec(stmt);
          this.db.exec("PRAGMA user_version = 2");
        } else if (version === 1) {
          for (const stmt of JUDGE_DDL) this.db.exec(stmt);
          this.db.exec("PRAGMA user_version = 2");
        }
        this.db.exec("COMMIT");
        return;
      } catch (e) {
        if (began) {
          try {
            this.db.exec("ROLLBACK");
          } catch {}
        }
        if (!isBusyError(e) || attempt >= attempts) throw e;
        waitBriefly(BUSY_WAIT_MS);
      }
    }
  }
  private inTx<T>(fn: () => T): T {
    const attempts = this.busyAttempts;
    for (let attempt = 1; ; attempt += 1) {
      let began = false;
      try {
        this.db.exec("BEGIN IMMEDIATE");
        began = true;
        const value = fn();
        this.db.exec("COMMIT");
        return value;
      } catch (e) {
        if (began) {
          try {
            this.db.exec("ROLLBACK");
          } catch {}
        }
        if (!isBusyError(e) || attempt >= attempts) throw e;
        waitBriefly(BUSY_WAIT_MS);
      }
    }
  }
  private inTxOnce<Value>(fn: () => Value): Value {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private enableWal(): void {
    const attempts = this.busyAttempts;
    for (let attempt = 1; ; attempt += 1) {
      try {
        this.db.exec("PRAGMA journal_mode = WAL");
        return;
      } catch (e) {
        if (!isBusyError(e) || attempt >= attempts) throw e;
        waitBriefly(BUSY_WAIT_MS);
      }
    }
  }
  close(): void {
    this.db.close();
  }
  journalMode(): string {
    const r = rows(this.db.prepare("PRAGMA journal_mode").all());
    return r.length > 0 ? textCol(r[0] ?? {}, "journal_mode") : "";
  }
  busyTimeout(): number {
    const r = rows(this.db.prepare("PRAGMA busy_timeout").all());
    return r.length > 0 ? intCol(r[0] ?? {}, "timeout") : 0;
  }
  userVersion(): number {
    const r = rows(this.db.prepare("PRAGMA user_version").all());
    return r.length > 0 ? intCol(r[0] ?? {}, "user_version") : 0;
  }
  tableNames(): string[] {
    return rows(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()).map((r) =>
      textCol(r, "name"),
    );
  }
  countRows(table: string): number {
    const r = rows(this.db.prepare("SELECT COUNT(*) AS n FROM " + table).all());
    return r.length > 0 ? intCol(r[0] ?? {}, "n") : 0;
  }

  listRepoHeadRows(): { repo: string; branch: string; oid: string; seenAt: string }[] {
    return rows(this.db.prepare("SELECT * FROM repo_heads ORDER BY repo, branch").all()).map((r) => ({
      repo: textCol(r, "repo"),
      branch: textCol(r, "branch"),
      oid: textCol(r, "oid"),
      seenAt: textCol(r, "seen_at"),
    }));
  }
  getRepoHeads(repo: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const r of rows(this.db.prepare("SELECT branch, oid FROM repo_heads WHERE repo = ?").all(repo)))
      out.set(textCol(r, "branch"), textCol(r, "oid"));
    return out;
  }
  getBranchStates(repo: string): Map<string, BranchState> {
    const out = new Map<string, BranchState>();
    for (const r of rows(this.db.prepare("SELECT * FROM branch_state WHERE repo = ?").all(repo))) {
      const s = readBranchState(r);
      out.set(s.branch, s);
    }
    return out;
  }
  listBranchStates(): BranchState[] {
    return rows(this.db.prepare("SELECT * FROM branch_state ORDER BY repo, branch").all()).map(readBranchState);
  }
  listRoundStatus(): RoundStatus[] {
    return rows(this.db.prepare("SELECT * FROM round_status ORDER BY repo").all()).map((r) => ({
      repo: textCol(r, "repo"),
      lastCompleteAt: textOrNull(r, "last_complete_at"),
      lastError: textOrNull(r, "last_error"),
    }));
  }
  listEvents(): Row[] {
    return rows(this.db.prepare("SELECT * FROM event ORDER BY seq").all());
  }
  listTriggers<Source extends keyof TriggerBySource>(filter?: { source: Source }): TriggerBySource[Source][] {
    const source = filter === undefined ? null : filter.source;
    let found = rows(this.db.prepare("SELECT * FROM event ORDER BY seq").all());
    if (source !== null) {
      found = rows(this.db.prepare("SELECT * FROM event WHERE source = ? ORDER BY seq").all(source));
    }
    return found
      .map(readTrigger)
      .filter((trigger): trigger is TriggerBySource[Source] => source === null || trigger.source === source);
  }
  hasEvent(key: string): boolean {
    return rows(this.db.prepare("SELECT id FROM event WHERE id = ?").all(key)).length > 0;
  }
  eventIdAtSeq(seq: number): string | undefined {
    const found = rows(this.db.prepare("SELECT id FROM event WHERE seq = ?").all(seq));
    return found.length > 0 ? textCol(found[0] ?? {}, "id") : undefined;
  }
  exportRowsAfter(seq: number): { seq: number; trigger: GitTrigger }[] {
    return rows(this.db.prepare("SELECT * FROM event WHERE seq > ? AND source = 'git' ORDER BY seq").all(seq)).map(
      (r) => {
        const trigger = readTrigger(r);
        if (trigger.source !== "git") throw new Error("bad event source");
        return { seq: intCol(r, "seq"), trigger };
      },
    );
  }
  listDispositions(): Disposition[];
  listDispositions(filter: { consumer: "notice" }): NoticeDisposition[];
  listDispositions(filter: { consumer: "judge" }): JudgeDisposition[];
  listDispositions(filter: { consumer: "router" }): RouterDisposition[];
  listDispositions(filter?: { consumer: "notice" | "judge" | "router" }): Disposition[] {
    const found =
      filter === undefined
        ? rows(this.db.prepare("SELECT * FROM disposition ORDER BY event_id, thread, consumer").all())
        : rows(
            this.db
              .prepare("SELECT * FROM disposition WHERE consumer = ? ORDER BY event_id, thread, consumer")
              .all(filter.consumer),
          );
    return found.map(readDisposition);
  }

  takeHold(card: string, token: string, at: string): boolean {
    return this.inTx(() => {
      this.db
        .prepare("INSERT OR IGNORE INTO judge_hold (card_id, token, started_at) VALUES (?, ?, ?)")
        .run(card, token, at);
      const holds = rows(this.db.prepare("SELECT token FROM judge_hold WHERE card_id = ?").all(card));
      return holds.length > 0 && textCol(holds[0] ?? {}, "token") === token;
    });
  }
  releaseHold(card: string, token: string): void {
    this.inTx(() => {
      this.db.prepare("DELETE FROM judge_hold WHERE card_id = ? AND token = ?").run(card, token);
    });
  }
  startSession(input: {
    id: string;
    cardId: string;
    triggerIds: string[];
    startedAt: string;
    deadlineAt: string;
  }): void {
    this.inTx(() => {
      this.db
        .prepare(
          "INSERT INTO judge_session (id, card_id, status, started_at, deadline_at) VALUES (?, ?, 'running', ?, ?)",
        )
        .run(input.id, input.cardId, input.startedAt, input.deadlineAt);
      const ins = this.db.prepare(
        "INSERT INTO ping_answer (trigger_id, card_id, state, session_id, reason) VALUES (?, ?, 'judging', ?, NULL)",
      );
      for (const triggerId of input.triggerIds) ins.run(triggerId, input.cardId, input.id);
    });
  }
  applyJudgment(input: {
    sessionId: string;
    token: string;
    movesJson: string;
    triggerIds: string[];
    dispositions: JudgeDisposition[];
    tokens: number | null;
    sessionFile: string | null;
    now: string;
  }): "applied" | "refused" {
    return this.inTx(() => {
      const found = rows(this.db.prepare("SELECT * FROM judge_session WHERE id = ?").all(input.sessionId));
      if (found.length === 0) return "refused";
      const session = readJudgeSession(found[0] ?? {});
      if (session.status !== "running") return "refused";
      let fenceNow = input.now;
      if (this.now !== null) {
        fenceNow = this.now();
      }
      if (fenceNow > session.deadlineAt) return "refused";
      const holds = rows(this.db.prepare("SELECT token FROM judge_hold WHERE card_id = ?").all(session.cardId));
      if (holds.length === 0 || textCol(holds[0] ?? {}, "token") !== input.token) return "refused";
      const judging = rows(
        this.db
          .prepare("SELECT trigger_id FROM ping_answer WHERE session_id = ? AND state = 'judging' ORDER BY trigger_id")
          .all(input.sessionId),
      ).map((r) => textCol(r, "trigger_id"));
      const wanted = [...input.triggerIds].sort();
      if (JSON.stringify(judging) !== JSON.stringify(wanted)) return "refused";
      const covered = [...new Set(input.dispositions.map((d) => d.eventId))].sort();
      if (JSON.stringify(covered) !== JSON.stringify(wanted)) return "refused";
      if (input.dispositions.length !== wanted.length) return "refused";
      if (input.dispositions.some((d) => d.thread !== "board:" + session.cardId)) return "refused";
      this.db
        .prepare(
          "UPDATE judge_session SET status = 'applied', moves = ?, tokens = ?, session_file = ?, ended_at = ? WHERE id = ?",
        )
        .run(input.movesJson, input.tokens, input.sessionFile, input.now, input.sessionId);
      const judge = this.db.prepare("UPDATE ping_answer SET state = 'judged' WHERE trigger_id = ? AND session_id = ?");
      for (const triggerId of input.triggerIds) judge.run(triggerId, input.sessionId);
      for (const d of input.dispositions) this.insertDisposition(d);
      this.db.prepare("DELETE FROM judge_hold WHERE card_id = ? AND token = ?").run(session.cardId, input.token);
      return "applied";
    });
  }
  failSession(input: { sessionId: string; token: string; failure: string; reason: string; endedAt: string }): void {
    this.inTx(() => {
      const found = rows(this.db.prepare("SELECT * FROM judge_session WHERE id = ?").all(input.sessionId));
      if (found.length === 0) return;
      const session = readJudgeSession(found[0] ?? {});
      if (session.status !== "running") return;
      this.db
        .prepare("UPDATE judge_session SET status = 'failed', failure = ?, ended_at = ? WHERE id = ?")
        .run(input.failure, input.endedAt, input.sessionId);
      this.db
        .prepare("UPDATE ping_answer SET state = 'not_answered', reason = ? WHERE session_id = ? AND state = 'judging'")
        .run(input.reason, input.sessionId);
      this.db.prepare("DELETE FROM judge_hold WHERE card_id = ? AND token = ?").run(session.cardId, input.token);
    });
  }
  markNotAnswered(input: { triggerIds: string[]; cardId: string; reason: string }): void {
    this.inTx(() => {
      const ins = this.db.prepare(
        "INSERT OR IGNORE INTO ping_answer (trigger_id, card_id, state, session_id, reason) VALUES (?, ?, 'not_answered', NULL, ?)",
      );
      for (const triggerId of input.triggerIds) ins.run(triggerId, input.cardId, input.reason);
    });
  }
  clearNotAnswered(trigger: string): boolean {
    return this.inTx(() => {
      const deleted = this.db
        .prepare("DELETE FROM ping_answer WHERE trigger_id = ? AND state = 'not_answered'")
        .run(trigger);
      return Number(deleted.changes) === 1;
    });
  }
  eligiblePings(): BoardTrigger[] {
    const found = rows(
      this.db
        .prepare(
          "SELECT event.* FROM event LEFT JOIN ping_answer ON ping_answer.trigger_id = event.id WHERE event.source = 'board' AND ping_answer.trigger_id IS NULL ORDER BY event.seq",
        )
        .all(),
    );
    const out: BoardTrigger[] = [];
    for (const r of found) {
      const trigger = readTrigger(r);
      if (trigger.source === "board") out.push(trigger);
    }
    return out;
  }
  unhandledDispatcherTriggers(): DispatcherTrigger[] {
    const found = rows(
      this.db
        .prepare(
          "SELECT event.* FROM event LEFT JOIN disposition ON disposition.event_id = event.id AND disposition.consumer = 'router' WHERE event.source = 'dispatcher' AND disposition.event_id IS NULL ORDER BY event.seq",
        )
        .all(),
    );
    const out: DispatcherTrigger[] = [];
    for (const row of found) {
      const trigger = readTrigger(row);
      if (trigger.source === "dispatcher") {
        out.push(trigger);
      }
    }
    return out;
  }
  eligibleDispatcherTriggers(): DispatcherTrigger[] {
    const found = rows(
      this.db
        .prepare(
          "SELECT event.* FROM event JOIN disposition ON disposition.event_id = event.id AND disposition.consumer = 'router' AND disposition.outcome = 'handed_to_judge' LEFT JOIN ping_answer ON ping_answer.trigger_id = event.id WHERE event.source = 'dispatcher' AND ping_answer.trigger_id IS NULL ORDER BY event.seq",
        )
        .all(),
    );
    const out: DispatcherTrigger[] = [];
    for (const row of found) {
      const trigger = readTrigger(row);
      if (trigger.source === "dispatcher") {
        out.push(trigger);
      }
    }
    return out;
  }
  unpostedSessions(): JudgeSessionRow[] {
    return rows(
      this.db
        .prepare("SELECT * FROM judge_session WHERE status = 'applied' AND post_result IS NULL ORDER BY started_at, id")
        .all(),
    ).map(readJudgeSession);
  }
  markPosted(session: string, posted: "posted" | "suppressed", at: string): void {
    this.inTx(() => {
      this.db.prepare("UPDATE judge_session SET post_result = ?, posted_at = ? WHERE id = ?").run(posted, at, session);
    });
  }
  startsSince(card: string, since: string): number {
    const found = rows(
      this.db.prepare("SELECT COUNT(*) AS n FROM judge_session WHERE card_id = ? AND started_at >= ?").all(card, since),
    );
    return found.length > 0 ? intCol(found[0] ?? {}, "n") : 0;
  }
  pingAnswers(): PingAnswerRow[] {
    const found = rows(
      this.db
        .prepare(
          "SELECT ping_answer.*, event.meta AS event_meta, judge_session.post_result AS session_post_result FROM ping_answer JOIN event ON event.id = ping_answer.trigger_id LEFT JOIN judge_session ON judge_session.id = ping_answer.session_id WHERE event.source = 'board' ORDER BY event.seq",
        )
        .all(),
    );
    return found.map((r) => {
      const state = textCol(r, "state");
      if (state !== "judging" && state !== "judged" && state !== "not_answered")
        throw new Error("bad ping_answer.state: " + state);
      return {
        triggerId: textCol(r, "trigger_id"),
        cardId: textCol(r, "card_id"),
        entryId: parseTriggerMeta("board", textCol(r, "event_meta")).entryId,
        state,
        sessionId: textOrNull(r, "session_id"),
        reason: textOrNull(r, "reason"),
        posted: textOrNull(r, "session_post_result") === "posted",
      };
    });
  }
  recoverAtStart(now: string): void {
    this.db.exec("PRAGMA busy_timeout = 0");
    try {
      this.inTxOnce(() => {
        this.db.exec("DELETE FROM judge_hold");
        this.db
          .prepare(
            "DELETE FROM ping_answer WHERE state = 'judging' AND session_id IN (SELECT id FROM judge_session WHERE status = 'running')",
          )
          .run();
        this.db
          .prepare(
            "UPDATE judge_session SET status = 'failed', failure = 'board restarted', ended_at = ? WHERE status = 'running'",
          )
          .run(now);
      });
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${String(this.busyTimeoutMs)}`);
    }
  }
  abandonRunning(sessionIds: string[], now: string): void {
    this.db.exec("PRAGMA busy_timeout = 0");
    try {
      this.inTxOnce(() => {
        for (const sessionId of sessionIds) {
          const found = rows(
            this.db.prepare("SELECT * FROM judge_session WHERE id = ? AND status = 'running'").all(sessionId),
          );
          if (found.length === 0) continue;
          const session = readJudgeSession(found[0] ?? {});
          this.db.prepare("DELETE FROM ping_answer WHERE state = 'judging' AND session_id = ?").run(sessionId);
          this.db
            .prepare(
              "UPDATE judge_session SET status = 'failed', failure = 'board restarted', ended_at = ? WHERE id = ?",
            )
            .run(now, sessionId);
          this.db.prepare("DELETE FROM judge_hold WHERE card_id = ?").run(session.cardId);
        }
      });
    } finally {
      this.db.exec(`PRAGMA busy_timeout = ${String(this.busyTimeoutMs)}`);
    }
  }

  insertEvent(trigger: Trigger): void {
    this.insertEventRow(trigger);
  }
  private insertEventRow(trigger: Trigger): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO event (id, seq, source, threads, actor, human, addressed, at, text, channel, url, machine, meta) VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM event), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        trigger.id,
        trigger.source,
        JSON.stringify(trigger.threads),
        trigger.actor,
        trigger.human ? 1 : 0,
        trigger.addressed,
        trigger.at,
        trigger.text,
        trigger.channel,
        trigger.url,
        trigger.machine,
        JSON.stringify(trigger.meta),
      );
  }
  insertDisposition(disposition: ReadonlyDisposition): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO disposition (event_id, thread, consumer, filtered, outcome, outcome_event_id, rule_id, policy_version, handbacks, at, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        disposition.eventId,
        disposition.thread,
        disposition.consumer,
        disposition.filtered ? 1 : 0,
        disposition.outcome,
        disposition.outcomeEventId,
        disposition.ruleId,
        disposition.policyVersion,
        JSON.stringify(disposition.handbacks),
        disposition.at,
        JSON.stringify(disposition.meta),
      );
  }
  applyRound(input: {
    repo: string;
    events: Trigger[];
    dispositions: Disposition[];
    branchStates: BranchState[];
    heads: Map<string, string>;
    at: string;
  }): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const e of input.events) this.insertEventRow(e);
      for (const d of input.dispositions) this.insertDisposition(d);
      this.db.prepare("DELETE FROM branch_state WHERE repo = ?").run(input.repo);
      const insState = this.db.prepare(
        "INSERT INTO branch_state (repo, branch, base, base_evidence, head_oid, base_oid, behind_by, status, since, last_event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const s of input.branchStates)
        insState.run(
          s.repo,
          s.branch,
          s.base,
          s.baseEvidence,
          s.headOid,
          s.baseOid,
          s.behindBy,
          s.status,
          s.since,
          s.lastEventId,
        );
      this.db.prepare("DELETE FROM repo_heads WHERE repo = ?").run(input.repo);
      const insHead = this.db.prepare("INSERT INTO repo_heads (repo, branch, oid, seen_at) VALUES (?, ?, ?, ?)");
      for (const [branch, oid] of input.heads) insHead.run(input.repo, branch, oid, input.at);
      this.db
        .prepare(
          "INSERT INTO round_status (repo, last_complete_at, last_error) VALUES (?, ?, NULL) ON CONFLICT(repo) DO UPDATE SET last_complete_at = excluded.last_complete_at, last_error = NULL",
        )
        .run(input.repo, input.at);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  recordRoundError(repo: string, detail: string): void {
    this.db
      .prepare(
        "INSERT INTO round_status (repo, last_complete_at, last_error) VALUES (?, NULL, ?) ON CONFLICT(repo) DO UPDATE SET last_error = excluded.last_error",
      )
      .run(repo, detail);
  }
}
function parseRecord(text: string): Record<string, unknown> {
  const v = parseJson(text);
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("expected a JSON object");
  const out: Record<string, unknown> = {};
  Object.assign(out, v);
  return out;
}
function parseDispositionMeta(consumer: string, text: string): Disposition["meta"] {
  const v = parseRecord(text);
  if (consumer === "notice") {
    const behindBy = v["behindBy"];
    if (typeof behindBy !== "number") throw new Error("bad disposition meta");
    return { behindBy };
  }
  if (consumer === "judge") {
    const judgmentId = v["judgmentId"];
    const tokens = v["tokens"];
    const sessionFile = v["sessionFile"];
    if (typeof judgmentId !== "string") throw new Error("bad disposition meta");
    if (tokens !== null && typeof tokens !== "number") throw new Error("bad disposition meta");
    if (sessionFile !== null && typeof sessionFile !== "string") throw new Error("bad disposition meta");
    return { judgmentId, tokens, sessionFile };
  }
  if (consumer === "router") {
    const { noteEntryId, planId, role, runId, runOutcome } = v;
    if (typeof planId !== "string" || !isPlanId(planId) || typeof runId !== "string" || !isRunId(runId)) {
      throw new TypeError("bad disposition meta");
    }
    if (typeof role !== "string") {
      throw new TypeError("bad disposition meta");
    }
    if (runOutcome !== "clean" && runOutcome !== "concern" && runOutcome !== "failed") {
      throw new Error("bad disposition meta");
    }
    if (noteEntryId !== null && typeof noteEntryId !== "string") {
      throw new TypeError("bad disposition meta");
    }
    return { noteEntryId, planId, role, runId, runOutcome };
  }
  throw new Error("bad disposition consumer");
}
function readDisposition(r: Row): Disposition {
  const consumer = textCol(r, "consumer");
  const fields = {
    eventId: textCol(r, "event_id"),
    thread: textCol(r, "thread"),
    filtered: intCol(r, "filtered") !== 0,
    outcomeEventId: textOrNull(r, "outcome_event_id"),
    ruleId: textCol(r, "rule_id"),
    policyVersion: intCol(r, "policy_version"),
    handbacks: parseStringArray(textCol(r, "handbacks")),
    at: textCol(r, "at"),
  };
  const meta = parseDispositionMeta(consumer, textCol(r, "meta"));
  if (consumer === "notice") {
    if (!("behindBy" in meta)) throw new Error("bad disposition meta");
    return { ...fields, consumer, outcome: textCol(r, "outcome"), meta };
  }
  if (consumer === "judge") {
    const outcome = textCol(r, "outcome");
    if (outcome !== "replied" && outcome !== "escalated") throw new Error("bad disposition outcome");
    if (!("judgmentId" in meta)) throw new Error("bad disposition meta");
    return { ...fields, consumer, outcome, meta };
  }
  if (consumer === "router") {
    const outcome = textCol(r, "outcome");
    if (outcome !== "noted" && outcome !== "handed_to_judge" && outcome !== "advanced") {
      throw new Error("bad disposition outcome");
    }
    if (!("planId" in meta)) {
      throw new Error("bad disposition meta");
    }
    return { ...fields, consumer, meta, outcome };
  }
  throw new Error("bad disposition consumer");
}
function readJudgeSession(r: Row): JudgeSessionRow {
  const status = textCol(r, "status");
  if (status !== "running" && status !== "applied" && status !== "failed")
    throw new Error("bad judge_session.status: " + status);
  const postedState = textOrNull(r, "post_result");
  if (postedState !== null && postedState !== "posted" && postedState !== "suppressed")
    throw new Error("bad judge_session.post_result: " + postedState);
  return {
    id: textCol(r, "id"),
    cardId: textCol(r, "card_id"),
    status,
    movesJson: textOrNull(r, "moves"),
    failure: textOrNull(r, "failure"),
    sessionFile: textOrNull(r, "session_file"),
    tokens: intOrNull(r, "tokens"),
    startedAt: textCol(r, "started_at"),
    deadlineAt: textCol(r, "deadline_at"),
    endedAt: textOrNull(r, "ended_at"),
    postOutcome: postedState,
    postedAt: textOrNull(r, "posted_at"),
  };
}
function readBranchState(r: Row): BranchState {
  const status = textCol(r, "status");
  if (status !== "up_to_date" && status !== "behind" && status !== "needs_base" && status !== "ambiguous")
    throw new Error("bad branch_state.status: " + status);
  return {
    repo: textCol(r, "repo"),
    branch: textCol(r, "branch"),
    base: textOrNull(r, "base"),
    baseEvidence: textOrNull(r, "base_evidence"),
    headOid: textCol(r, "head_oid"),
    baseOid: textOrNull(r, "base_oid"),
    behindBy: intOrNull(r, "behind_by"),
    status,
    since: textCol(r, "since"),
    lastEventId: textOrNull(r, "last_event_id"),
  };
}
export { textCol, textOrNull, intCol };
