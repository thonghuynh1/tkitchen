import { readSimStamp, runSimChanged } from "./sim-changed.ts";
import { spawnSync } from "node:child_process";

const SUCCESS = 0;
const SHORT_SHA_START = 0;
const SHORT_SHA_LENGTH = 7;

function gitOutput(cwd: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string } {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: run.status === SUCCESS, stdout: run.stdout.trim() };
}

function cleanHeadSha(cwd: string): string | null {
  const status = gitOutput(cwd, ["status", "--porcelain"]);
  if (!status.ok || status.stdout !== "") {
    return null;
  }
  const head = gitOutput(cwd, ["rev-parse", "HEAD"]);
  if (!head.ok || head.stdout === "") {
    return null;
  }
  return head.stdout;
}

function runPrePushSim(cwd: string): number {
  const headSha = cleanHeadSha(cwd);
  if (headSha !== null && readSimStamp(cwd) === headSha) {
    console.log(`sim: PASS (cached for ${headSha.slice(SHORT_SHA_START, SHORT_SHA_LENGTH)})`);
    return SUCCESS;
  }
  return runSimChanged(cwd, { forceFull: true });
}

process.exitCode = runPrePushSim(process.cwd());
