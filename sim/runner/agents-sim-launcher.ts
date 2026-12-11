import type { RunCheck, RunLauncher, RunSpec } from "../../modules/dispatcher/index.ts";

const FIRST_PID = 2000;
const ONE = 1;

class AgentsFakeLauncher implements RunLauncher {
  public failStart: string | null = null;
  public readonly started: RunSpec[] = [];
  public readonly stopped = new Set<string>();
  private readonly checks = new Map<string, RunCheck>();
  private nextPid = FIRST_PID;

  public async startRun(spec: RunSpec): Promise<{ readonly handle: string }> {
    if (this.failStart !== null) {
      throw new Error(this.failStart);
    }
    this.started.push(spec);
    const handle = `sim-pid-${String(this.nextPid)}`;
    this.nextPid += ONE;
    this.checks.set(handle, { errorText: null, exitCode: null, liveness: "running" });
    return { handle };
  }

  public async checkRun(handle: string): Promise<RunCheck> {
    return this.checks.get(handle) ?? { errorText: null, exitCode: null, liveness: "exited" };
  }

  public async stopRun(handle: string): Promise<void> {
    this.stopped.add(handle);
    this.checks.set(handle, { errorText: null, exitCode: null, liveness: "exited" });
  }

  public setCheck(handle: string, check: RunCheck): void {
    this.checks.set(handle, check);
  }

  public markExited(handle: string, exitCode: number | null, errorText: string | null): void {
    this.checks.set(handle, { errorText, exitCode, liveness: "exited" });
  }
}

export { AgentsFakeLauncher };
