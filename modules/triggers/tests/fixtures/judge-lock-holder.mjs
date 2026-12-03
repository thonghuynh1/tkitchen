import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const dbPath = process.argv[2];
const dir = process.argv[3];
const holdMs = Number(process.argv[4]);
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000");
db.exec("BEGIN IMMEDIATE");
writeFileSync(join(dir, "lock-held"), "1");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, holdMs);
db.exec("COMMIT");
db.close();
writeFileSync(join(dir, "lock-released"), "1");
