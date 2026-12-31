import { env } from "node:process";
import path from "node:path";
import { readFile } from "node:fs/promises";

const APPS_DIR = path.resolve(import.meta.dirname, "..", "apps");
const BASE = env.FABRIC_URL ?? "http://127.0.0.1:8790";

async function loadAppFiles(entryFile, helperFile) {
  const [indexJs, helperJs] = await Promise.all([
    readFile(path.join(APPS_DIR, entryFile), "utf8"),
    readFile(path.join(APPS_DIR, helperFile), "utf8"),
  ]);
  return { [helperFile]: helperJs, "index.js": indexJs };
}

async function publishApp(mount, files, note) {
  const res = await fetch(`${BASE}/_kernel/publish`, {
    body: JSON.stringify({ author: "seed", files, mount, note }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`Failed to publish ${mount}: ${JSON.stringify(body)}`);
  }
  console.log(`Published ${mount} v${String(body.version)} in ${String(body.deployMs)}ms`);
}

async function loadSingleApp(entryFile) {
  const indexJs = await readFile(path.join(APPS_DIR, entryFile), "utf8");
  return { "index.js": indexJs };
}

await publishApp("/", await loadAppFiles("board.js", "board-helpers.js"), "Seed Waiter Board");
await publishApp("/projections", await loadAppFiles("projections.js", "projections-helpers.js"), "Seed Projections");
await publishApp("/ui-kit", await loadSingleApp("ui-kit.js"), "Seed UI Kit Workbench");
console.log(
  `Ready:\n  Board:       ${BASE}/\n  Projections: ${BASE}/projections\n  UI Kit:      ${BASE}/ui-kit\n  Kernel apps: ${BASE}/_kernel/apps`,
);
