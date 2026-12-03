import type {
  BoardTrigger,
  GitTrigger,
  Store,
  Disposition,
  JudgeDisposition,
  NoticeDisposition,
  Trigger,
  RoundStatus,
} from "../../modules/triggers/index.ts";
import type { BranchState } from "../../modules/branches/index.ts";
import type { KitchenStore } from "../../modules/triggers/adapters.ts";

export class SimStore implements Store {
  readonly txLog: string[] = [];
  readonly portCallsDuringTx: string[] = [];
  private txOpen = false;
  private readonly inner: KitchenStore;
  constructor(inner: KitchenStore) {
    this.inner = inner;
  }
  getRepoHeads(repo: string): Map<string, string> {
    return this.inner.getRepoHeads(repo);
  }
  listRepoHeadRows(): { repo: string; branch: string; oid: string; seenAt: string }[] {
    return this.inner.listRepoHeadRows();
  }
  getBranchStates(repo: string): Map<string, BranchState> {
    return this.inner.getBranchStates(repo);
  }
  listBranchStates(): BranchState[] {
    return this.inner.listBranchStates();
  }
  listRoundStatus(): RoundStatus[] {
    return this.inner.listRoundStatus();
  }
  listTriggers(): Trigger[];
  listTriggers(filter: { source: "git" }): GitTrigger[];
  listTriggers(filter: { source: "board" }): BoardTrigger[];
  listTriggers(filter?: { source: "git" | "board" }): Trigger[] {
    if (filter === undefined) return this.inner.listTriggers();
    return filter.source === "git"
      ? this.inner.listTriggers({ source: "git" })
      : this.inner.listTriggers({ source: "board" });
  }
  eventIdAtSeq(seq: number): string | undefined {
    return this.inner.eventIdAtSeq(seq);
  }
  rowsAfter(seq: number): { seq: number; trigger: GitTrigger }[] {
    return this.inner.exportRowsAfter(seq);
  }
  listDispositions(): Disposition[];
  listDispositions(filter: { consumer: "notice" }): NoticeDisposition[];
  listDispositions(filter: { consumer: "judge" }): JudgeDisposition[];
  listDispositions(filter?: { consumer: "notice" | "judge" }): Disposition[] {
    if (filter === undefined) return this.inner.listDispositions();
    return filter.consumer === "notice"
      ? this.inner.listDispositions({ consumer: "notice" })
      : this.inner.listDispositions({ consumer: "judge" });
  }
  applyRound(input: {
    repo: string;
    events: Trigger[];
    dispositions: Disposition[];
    branchStates: BranchState[];
    heads: Map<string, string>;
    at: string;
  }): void {
    this.beginTx();
    try {
      this.inner.applyRound(input);
    } finally {
      this.commitTx();
    }
  }
  recordRoundError(repo: string, message: string): void {
    this.inner.recordRoundError(repo, message);
  }
  beginTx(): void {
    if (this.txOpen) return;
    this.txOpen = true;
    this.txLog.push("BEGIN");
  }
  commitTx(): void {
    if (!this.txOpen) return;
    this.txOpen = false;
    this.txLog.push("COMMIT");
  }
  notePortCall(method: string): void {
    if (this.txOpen) this.portCallsDuringTx.push(method);
  }
  isTxOpen(): boolean {
    return this.txOpen;
  }
  eventCount(): number {
    return this.inner.countRows("event");
  }
  dispositionCount(): number {
    return this.inner.countRows("disposition");
  }
  close(): void {
    this.inner.close();
  }
}
