const threads = process.getBuiltinModule("node:worker_threads");
const { parentPort: stationPort } = threads;
const shared: unknown = threads.workerData;
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");

const STATE_INDEX = 0;
const HELD = 1;
const FREE = 2;
const BUSY_TIMEOUT_MS = 5000;

interface HoldRequest {
  readonly dbPath: string;
  readonly holdMs: number;
}

if (!(shared instanceof SharedArrayBuffer)) {
  throw new TypeError("expected the shared lock state");
}
const signal = new Int32Array(shared);

function announce(state: number): void {
  Atomics.store(signal, STATE_INDEX, state);
  Atomics.notify(signal, STATE_INDEX);
}

function hold(request: HoldRequest): void {
  const db = new DatabaseSync(request.dbPath);
  db.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
  db.exec("BEGIN IMMEDIATE");
  announce(HELD);
  setTimeout(() => {
    db.exec("COMMIT");
    db.close();
    announce(FREE);
  }, request.holdMs);
}

if (stationPort !== null) {
  stationPort.on("message", hold);
}

export type { HoldRequest };
