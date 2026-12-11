import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KitchenStore } from "../../adapters.ts";

const dbPath = process.argv[2];
const dir = process.argv[3];
const name = process.argv[4];
writeFileSync(join(dir, "ready-" + name), "1");
const signal = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(join(dir, "go"))) Atomics.wait(signal, 0, 0, 2);
const store = new KitchenStore(dbPath);
if (store.userVersion() !== 3) process.exit(2);
store.close();
writeFileSync(join(dir, "done-" + name), "1");
