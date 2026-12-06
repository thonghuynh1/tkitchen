import type { HoldRequest } from "./plans-lock-holder.ts";

const { Worker } = process.getBuiltinModule("node:worker_threads");

const STATE_INDEX = 0;
const IDLE = 0;
const HELD = 1;
const FREE = 2;
const WAIT_MS = 10_000;
const SIGNAL_BYTES = 4;

interface LockHolder {
  readonly signal: Int32Array;
  readonly station: InstanceType<typeof Worker>;
}

let holder: LockHolder | null = null;

function lockHolder(): LockHolder {
  if (holder === null) {
    const shared = new SharedArrayBuffer(SIGNAL_BYTES);
    const station = new Worker(new URL("plans-lock-holder.ts", import.meta.url), { workerData: shared });
    station.unref();
    holder = { signal: new Int32Array(shared), station };
  }
  return holder;
}

function awaitState(signal: Readonly<Int32Array>, wanted: number): void {
  while (Atomics.load(signal, STATE_INDEX) !== wanted) {
    const outcome = Atomics.wait(signal, STATE_INDEX, Atomics.load(signal, STATE_INDEX), WAIT_MS);
    if (outcome === "timed-out") {
      throw new Error(`the lock holder did not reach state ${String(wanted)}`);
    }
  }
}

export function holdWriteLock(dbPath: string, holdMs: number): { readonly released: () => void } {
  const { signal, station } = lockHolder();
  Atomics.store(signal, STATE_INDEX, IDLE);
  const request: HoldRequest = { dbPath, holdMs };
  station.postMessage(request, []);
  awaitState(signal, HELD);
  return {
    released: () => {
      awaitState(signal, FREE);
    },
  };
}

export async function stopLockHolder(): Promise<void> {
  if (holder !== null) {
    const { station } = holder;
    holder = null;
    await station.terminate();
  }
}
