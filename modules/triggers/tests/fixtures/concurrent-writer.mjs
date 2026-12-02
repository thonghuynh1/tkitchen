import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KitchenStore } from "../../adapters.ts";

const dbPath = process.argv[2];
const prefix = process.argv[3];
const count = Number(process.argv[4]);
const dir = process.argv[5];
writeFileSync(join(dir, "ready-" + prefix), "1");
const signal = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(join(dir, "go"))) Atomics.wait(signal, 0, 0, 2);
const store = new KitchenStore(dbPath);
for (let i = 0; i < count; i += 1) {
  store.insertEvent({
    id: prefix + String(i),
    source: "board",
    threads: ["card:card-1"],
    actor: "alice",
    human: true,
    addressed: null,
    at: "2026-01-01T00:01:00.000Z",
    text: "@waiter please look",
    channel: null,
    url: null,
    machine: "m",
    meta: { cardId: "card-1", entryId: "entry-" + String(i), seq: i + 1 },
  });
}
store.close();
