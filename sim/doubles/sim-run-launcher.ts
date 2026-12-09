import type { RunLauncher, RunLiveness, RunSpec } from "../../modules/dispatcher/index.ts";

const FIRST_PID = 1000;
const ONE = 1;

class FakeRunLauncher implements RunLauncher {
  public failStart: string | null = null;
  public ignoreDeath = false;
  public readonly started: RunSpec[] = [];
  private readonly live = new Set<string>();
  private nextPid = FIRST_PID;

  public async startRun(spec: RunSpec): Promise<{ readonly handle: string }> {
    if (this.failStart !== null) {
      throw new Error(this.failStart);
    }
    this.started.push(spec);
    const handle = String(this.nextPid);
    this.nextPid += ONE;
    this.live.add(handle);
    return { handle };
  }

  public async checkRun(handle: string): Promise<RunLiveness> {
    if (this.ignoreDeath || this.live.has(handle)) {
      return "running";
    }
    return "exited";
  }

  public liveHandles(): readonly string[] {
    return [...this.live];
  }

  public kill(handle: string): void {
    this.live.delete(handle);
  }

  public killAll(): void {
    this.live.clear();
  }
}

export { FakeRunLauncher };
