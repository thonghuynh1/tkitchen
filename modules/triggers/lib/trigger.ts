import type { PlanId, RunId, WorkId } from "../../plans/index.ts";
import { isPlanId, isRunId, isWorkId } from "../../plans/index.ts";
import type { CardId } from "../../cards/index.ts";
import { createHash } from "node:crypto";
import { isCardId } from "../../cards/index.ts";

interface TriggerFields {
  id: string;
  threads: string[];
  actor: string;
  human: boolean;
  addressed: string | null;
  at: string;
  text: string | null;
  channel: string | null;
  url: string | null;
  machine: string;
}
interface TriggerMetaMap {
  board: WaiterPingMeta;
  dispatcher: RunFinishedMeta;
  git: BaseMovedMeta;
}
function badMeta(): never {
  throw new Error("bad event meta");
}
function parseMetaRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("bad event meta");
  const record: Record<string, unknown> = {};
  Object.assign(record, parsed);
  return record;
}
function parseGitMeta(text: string): BaseMovedMeta {
  const v = parseMetaRecord(text);
  const base = v["base"];
  const oldHead = v["oldHead"];
  const newHead = v["newHead"];
  if (typeof base !== "string" || typeof oldHead !== "string" || typeof newHead !== "string")
    throw new Error("bad event meta");
  return { base, oldHead, newHead };
}
function parseBoardMeta(text: string): WaiterPingMeta {
  const record = parseMetaRecord(text);
  const cardId = record["cardId"];
  const entryId = record["entryId"];
  const seq = record["seq"];
  if (typeof cardId !== "string" || typeof entryId !== "string" || typeof seq !== "number" || !Number.isInteger(seq))
    throw new Error("bad event meta");
  return { cardId, entryId, seq };
}
function stringOf(value: unknown): string {
  if (typeof value !== "string") {
    return badMeta();
  }
  return value;
}
function nullableStringOf(value: unknown): string | null {
  if (value === null) {
    return null;
  }
  return stringOf(value);
}
function cardIdOf(value: unknown): CardId {
  const text = stringOf(value);
  if (!isCardId(text)) {
    return badMeta();
  }
  return text;
}
function planIdOf(value: unknown): PlanId {
  const text = stringOf(value);
  if (!isPlanId(text)) {
    return badMeta();
  }
  return text;
}
function workIdOf(value: unknown): WorkId {
  const text = stringOf(value);
  if (!isWorkId(text)) {
    return badMeta();
  }
  return text;
}
function runIdOf(value: unknown): RunId {
  const text = stringOf(value);
  if (!isRunId(text)) {
    return badMeta();
  }
  return text;
}
function runOutcomeOf(value: unknown): RunFinishedMeta["outcome"] {
  if (value === "clean" || value === "concern" || value === "failed") {
    return value;
  }
  return badMeta();
}
function parseDispatcherMeta(text: string): RunFinishedMeta {
  const record = parseMetaRecord(text);
  return {
    cardId: cardIdOf(record["cardId"]),
    concern: nullableStringOf(record["concern"]),
    outcome: runOutcomeOf(record["outcome"]),
    planId: planIdOf(record["planId"]),
    role: stringOf(record["role"]),
    runId: runIdOf(record["runId"]),
    stepKey: nullableStringOf(record["stepKey"]),
    workId: workIdOf(record["workId"]),
  };
}
const META_PARSERS: { [Source in keyof TriggerMetaMap]: (text: string) => TriggerMetaMap[Source] } = {
  board: parseBoardMeta,
  dispatcher: parseDispatcherMeta,
  git: parseGitMeta,
};

export interface BaseMovedMeta {
  base: string;
  oldHead: string;
  newHead: string;
}
export interface WaiterPingMeta {
  cardId: string;
  entryId: string;
  seq: number;
}
export interface RunFinishedMeta {
  cardId: CardId;
  concern: string | null;
  outcome: "clean" | "concern" | "failed";
  planId: PlanId;
  role: string;
  runId: RunId;
  stepKey: string | null;
  workId: WorkId;
}
export interface GitTrigger extends TriggerFields {
  source: "git";
  meta: BaseMovedMeta;
}
export interface BoardTrigger extends TriggerFields {
  source: "board";
  meta: WaiterPingMeta;
}
export interface DispatcherTrigger extends TriggerFields {
  source: "dispatcher";
  meta: RunFinishedMeta;
}
export type Trigger = GitTrigger | BoardTrigger | DispatcherTrigger;
export interface TriggerBySource {
  board: BoardTrigger;
  dispatcher: DispatcherTrigger;
  git: GitTrigger;
}
export function parseTriggerMeta<Source extends keyof TriggerMetaMap>(
  source: Source,
  text: string,
): TriggerMetaMap[Source] {
  return META_PARSERS[source](text);
}
export function triggerId(repo: string, base: string, newHead: string): string {
  return createHash("sha256")
    .update("git-base\0" + repo + "\0" + base + "\0" + newHead, "utf8")
    .digest("hex");
}
export function threadFor(repo: string, branch: string): string {
  return "git:" + repo + ":" + branch;
}
export function baseMovedTrigger(input: {
  repo: string;
  base: string;
  oldHead: string;
  newHead: string;
  children: string[];
  at: string;
  machine: string;
}): GitTrigger {
  const threads = [...input.children].sort().map((c) => threadFor(input.repo, c));
  return {
    id: triggerId(input.repo, input.base, input.newHead),
    source: "git",
    threads,
    actor: "git",
    human: false,
    addressed: null,
    at: input.at,
    text: null,
    channel: null,
    url: null,
    machine: input.machine,
    meta: { base: input.base, oldHead: input.oldHead, newHead: input.newHead },
  };
}
export function runFinishedTriggerId(runId: RunId): string {
  return createHash("sha256").update(`dispatcher-run-finished\0${runId}`, "utf8").digest("hex");
}
export function runFinishedTrigger(input: {
  readonly at: string;
  readonly cardId: CardId;
  readonly concern: string | null;
  readonly machine: string;
  readonly outcome: "clean" | "concern" | "failed";
  readonly planId: PlanId;
  readonly role: string;
  readonly runId: RunId;
  readonly stepKey: string | null;
  readonly workId: WorkId;
}): DispatcherTrigger {
  return {
    actor: "dispatcher",
    addressed: null,
    at: input.at,
    channel: null,
    human: false,
    id: runFinishedTriggerId(input.runId),
    machine: input.machine,
    meta: {
      cardId: input.cardId,
      concern: input.concern,
      outcome: input.outcome,
      planId: input.planId,
      role: input.role,
      runId: input.runId,
      stepKey: input.stepKey,
      workId: input.workId,
    },
    source: "dispatcher",
    text: null,
    threads: [`board:${input.cardId}`],
    url: null,
  };
}
