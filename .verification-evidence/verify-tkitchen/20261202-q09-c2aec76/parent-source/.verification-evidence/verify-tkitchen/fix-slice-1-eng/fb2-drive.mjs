// FB-2 driver: start the real board CLI from the engineer worktree with the fake-GitHub shim,
// then run the unmodified logout probes against it.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = "C:/GitRepos/worktrees/tkitchen/tstack-3e70c8f0";
const EV = "C:/Hackathon/tkitchen/.verification-evidence/verify-tkitchen/fix-slice-1-eng";
const home = mkdtempSync(join(tmpdir(), "fb2-home-"));
const users = JSON.stringify({ owner: [42, "owner"], alice: [2, "alice"] });
const child = spawn(
  process.execPath,
  [
    "--import",
    "file:///C:/Hackathon/tkitchen/.verification-skills/verify-tkitchen/scripts/fake-github-fetch.mjs",
    join(REPO, "modules/cli/lib/adapters/main.ts"),
    "board",
    "--port",
    "47831",
  ],
  {
    cwd: REPO,
    env: {
      ...process.env,
      TKITCHEN_HOME: home,
      TKITCHEN_GITHUB_CLIENT_ID: "verify-client",
      TKITCHEN_GITHUB_CLIENT_SECRET: "verify-secret",
      TKITCHEN_BOARD_OWNER_GITHUB_ID: "42",
      FAKE_GITHUB_USERS: users,
      FAKE_GITHUB_LOG: join(EV, "fb2-fake-github.log"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
child.stderr.on("data", (d) => process.stderr.write(d));
const base = "http://127.0.0.1:47831";
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i += 1) {
    try {
      const r = await fetch(base + "/v1/health");
      up = r.status === 200;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!up) throw new Error("board did not come up");
  const run = (args) =>
    new Promise((resolveRun, rejectRun) => {
      const p = spawn(process.execPath, args, { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("exit", (code) => resolveRun({ code, out: out.trim() }));
      p.on("error", rejectRun);
    });
  const setup = await run([join(REPO, ".scratch/waiter-board/evidence/slice-1-probes/logout-probe-setup.mjs"), base]);
  console.log("setup exit", setup.code, setup.out);
  const [alice, owner, cardId] = setup.out.split(/\s+/);
  const probe = await run([
    join(REPO, ".scratch/waiter-board/evidence/slice-1-probes/logout-closes-stream.probe.mjs"),
    base,
    alice,
    owner,
    cardId,
  ]);
  console.log("probe exit", probe.code);
  console.log(probe.out);
  process.exitCode = probe.code === 0 ? 0 : 1;
} finally {
  child.kill();
}
