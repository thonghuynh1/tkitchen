import type { Scheduler } from "../../platform/index.ts";

const FROM_START = 0;

class TimerScheduler implements Scheduler {
  private readonly waiting: PromiseWithResolvers<null>[] = [];

  public async sleep(): Promise<void> {
    const gate = Promise.withResolvers<null>();
    this.waiting.push(gate);
    await gate.promise;
  }

  public sleepers(): number {
    return this.waiting.length;
  }

  public fire(): void {
    for (const gate of this.waiting.splice(FROM_START)) {
      gate.resolve(null);
    }
  }
}

export { TimerScheduler };
