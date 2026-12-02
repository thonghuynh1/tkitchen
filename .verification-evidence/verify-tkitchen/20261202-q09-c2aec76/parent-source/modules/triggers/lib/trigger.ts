import { createHash } from "node:crypto";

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
export interface GitTrigger extends TriggerFields {
  source: "git";
  meta: BaseMovedMeta;
}
export interface BoardTrigger extends TriggerFields {
  source: "board";
  meta: WaiterPingMeta;
}
export type Trigger = GitTrigger | BoardTrigger;
export function parseTriggerMeta(source: "git", text: string): BaseMovedMeta;
export function parseTriggerMeta(source: "board", text: string): WaiterPingMeta;
export function parseTriggerMeta(source: string, text: string): BaseMovedMeta | WaiterPingMeta;
export function parseTriggerMeta(source: string, text: string): BaseMovedMeta | WaiterPingMeta {
  if (source !== "git" && source !== "board") throw new Error("bad event source");
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("bad event meta");
  const v: Record<string, unknown> = {};
  Object.assign(v, parsed);
  if (source === "git") {
    const base = v["base"];
    const oldHead = v["oldHead"];
    const newHead = v["newHead"];
    if (typeof base !== "string" || typeof oldHead !== "string" || typeof newHead !== "string")
      throw new Error("bad event meta");
    return { base, oldHead, newHead };
  }
  const cardId = v["cardId"];
  const entryId = v["entryId"];
  const seq = v["seq"];
  if (typeof cardId !== "string" || typeof entryId !== "string" || typeof seq !== "number" || !Number.isInteger(seq))
    throw new Error("bad event meta");
  return { cardId, entryId, seq };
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
