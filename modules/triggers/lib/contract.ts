import type { BranchState } from "../../branches/index.ts";
import type { Disposition, JudgeDisposition, NoticeDisposition } from "./disposition.ts";
import type { BoardTrigger, GitTrigger, Trigger } from "./trigger.ts";

export interface RoundStatus {
  repo: string;
  lastCompleteAt: string | null;
  lastError: string | null;
}
export interface Store {
  getRepoHeads(repo: string): Map<string, string>;
  getBranchStates(repo: string): Map<string, BranchState>;
  listBranchStates(): BranchState[];
  listRoundStatus(): RoundStatus[];
  listTriggers(): Trigger[];
  listTriggers(filter: { source: "git" }): GitTrigger[];
  listTriggers(filter: { source: "board" }): BoardTrigger[];
  listDispositions(): Disposition[];
  listDispositions(filter: { consumer: "notice" }): NoticeDisposition[];
  listDispositions(filter: { consumer: "judge" }): JudgeDisposition[];
  listDispositions(filter?: { consumer: "notice" | "judge" }): Disposition[];
  applyRound(input: {
    repo: string;
    events: Trigger[];
    dispositions: Disposition[];
    branchStates: BranchState[];
    heads: Map<string, string>;
    at: string;
  }): void;
  recordRoundError(repo: string, message: string): void;
  beginTx?(): void;
  commitTx?(): void;
}
