import type { RunCheck, RunHandle, RunLauncher, RunSpec } from "../index.ts";
import { ProcessCrash } from "../../platform/index.ts";

const FIRST_PID = 100;
const ONE = 1;

interface ExitDetail {
  readonly errorText: string | null;
  readonly exitCode: number | null;
}

class FakeLauncher implements RunLauncher {
  private readonly live = new Set<string>();
  private readonly liveErrors = new Map<string, string>();
  private readonly exitDetails = new Map<string, ExitDetail>();
  private readonly specs: RunSpec[] = [];
  private readonly stopped: string[] = [];
  private blind = false;
  private checkCrash = false;
  private failure: string | null = null;
  private nextPid = FIRST_PID;
  private startCrash = false;

  public async startRun(spec: RunSpec): Promise<RunHandle> {
    if (this.startCrash) {
      throw new ProcessCrash("simulated crash during launch");
    }
    if (this.failure !== null) {
      throw new Error(this.failure);
    }
    this.specs.push(spec);
    const handle = `pid-${String(this.nextPid)}`;
    this.nextPid += ONE;
    this.live.add(handle);
    return { handle };
  }

  private exitedCheck(handle: string): RunCheck {
    const detail = this.exitDetails.get(handle);
    if (detail) {
      return { errorText: detail.errorText, exitCode: detail.exitCode, liveness: "exited" };
    }
    return { errorText: null, exitCode: null, liveness: "exited" };
  }

  public async checkRun(handle: string): Promise<RunCheck> {
    if (this.checkCrash) {
      throw new ProcessCrash("simulated crash during check");
    }
    if (this.blind) {
      throw new Error("probe broke");
    }
    if (this.live.has(handle)) {
      return { errorText: this.liveErrors.get(handle) ?? null, exitCode: null, liveness: "running" };
    }
    return this.exitedCheck(handle);
  }

  public async stopRun(handle: string): Promise<void> {
    this.stopped.push(handle);
    this.live.delete(handle);
    this.liveErrors.delete(handle);
  }

  public started(): readonly RunSpec[] {
    return [...this.specs];
  }

  public stoppedHandles(): readonly string[] {
    return [...this.stopped];
  }

  public failStartsWith(text: string | null): void {
    this.failure = text;
  }

  public crashStarts(): void {
    this.startCrash = true;
  }

  public breakChecks(): void {
    this.blind = true;
  }

  public crashChecks(): void {
    this.checkCrash = true;
  }

  public kill(handle: string, detail?: ExitDetail): void {
    this.live.delete(handle);
    this.liveErrors.delete(handle);
    if (detail) {
      this.exitDetails.set(handle, detail);
    }
  }

  public reportRunningError(handle: string, errorText: string): void {
    this.liveErrors.set(handle, errorText);
  }
}

export { FakeLauncher };
