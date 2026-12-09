import type { RunHandle, RunLauncher, RunLiveness, RunSpec } from "../index.ts";
import { ProcessCrash } from "../../platform/index.ts";

const FIRST_PID = 100;
const ONE = 1;

class FakeLauncher implements RunLauncher {
  private readonly live = new Set<string>();
  private readonly specs: RunSpec[] = [];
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

  public async checkRun(handle: string): Promise<RunLiveness> {
    if (this.checkCrash) {
      throw new ProcessCrash("simulated crash during check");
    }
    if (this.blind) {
      throw new Error("probe broke");
    }
    if (this.live.has(handle)) {
      return "running";
    }
    return "exited";
  }

  public started(): readonly RunSpec[] {
    return [...this.specs];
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

  public kill(handle: string): void {
    this.live.delete(handle);
  }
}

export { FakeLauncher };
