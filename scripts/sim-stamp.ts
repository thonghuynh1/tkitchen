import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

interface ChangedFile {
  readonly path: string;
  readonly status: string;
}

const STAMP_SEGMENTS = ["node_modules", ".cache", "sim-pass-sha"] as const;
const CHANGED_STAMP_SEGMENTS = ["node_modules", ".cache", "sim-changed-pass-sha"] as const;
const TEST_STAMP_SEGMENTS = ["node_modules", ".cache", "test-pass-sha"] as const;
const TEST_CHANGED_STAMP_SEGMENTS = ["node_modules", ".cache", "test-changed-pass-sha"] as const;
const SUCCESS = 0;
const FIRST = 0;
const SECOND = 1;
const THIRD = 2;
const RENAMED = "R";

function readStampFile(file: string): string | null {
  if (!existsSync(file)) {
    return null;
  }
  const sha = readFileSync(file, "utf8").trim();
  if (sha === "") {
    return null;
  }
  return sha;
}

function writeStampFile(file: string, sha: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${sha.trim()}\n`, "utf8");
}

function readSimStamp(cwd: string): string | null {
  return readStampFile(path.join(cwd, ...STAMP_SEGMENTS));
}

function writeSimStamp(cwd: string, sha: string): void {
  writeStampFile(path.join(cwd, ...STAMP_SEGMENTS), sha);
}

function readSimChangedStamp(cwd: string): string | null {
  return readStampFile(path.join(cwd, ...CHANGED_STAMP_SEGMENTS));
}

function writeSimChangedStamp(cwd: string, sha: string): void {
  writeStampFile(path.join(cwd, ...CHANGED_STAMP_SEGMENTS), sha);
}

function readTestStamp(cwd: string): string | null {
  return readStampFile(path.join(cwd, ...TEST_STAMP_SEGMENTS));
}

function writeTestStamp(cwd: string, sha: string): void {
  writeStampFile(path.join(cwd, ...TEST_STAMP_SEGMENTS), sha);
}

function readTestChangedStamp(cwd: string): string | null {
  return readStampFile(path.join(cwd, ...TEST_CHANGED_STAMP_SEGMENTS));
}

function writeTestChangedStamp(cwd: string, sha: string): void {
  writeStampFile(path.join(cwd, ...TEST_CHANGED_STAMP_SEGMENTS), sha);
}

function runGit(cwd: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string } {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: run.status === SUCCESS, stdout: run.stdout.trim() };
}

function refExists(cwd: string, ref: string): boolean {
  return runGit(cwd, ["rev-parse", "--verify", "--quiet", ref]).ok;
}

function originHeadRef(cwd: string): string | null {
  const originHead = runGit(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead.ok && originHead.stdout !== "" && refExists(cwd, originHead.stdout)) {
    return originHead.stdout;
  }
  return null;
}

function defaultBaseRef(cwd: string): string {
  const head = originHeadRef(cwd);
  if (head !== null) {
    return head;
  }
  if (refExists(cwd, "origin/main")) {
    return "origin/main";
  }
  if (refExists(cwd, "main")) {
    return "main";
  }
  return "HEAD";
}

function toChangedFile(status: string, firstPath: string, secondPath: string): ChangedFile | null {
  if (status === "" || firstPath === "") {
    return null;
  }
  if (status.startsWith(RENAMED) && secondPath !== "") {
    return { path: secondPath, status: RENAMED };
  }
  return { path: firstPath, status };
}

function parseNameStatusLine(line: string): ChangedFile | null {
  const trimmed = line.trim();
  if (trimmed === "") {
    return null;
  }
  const parts = trimmed.split("\t");
  return toChangedFile(parts[FIRST] ?? "", parts[SECOND] ?? "", parts[THIRD] ?? "");
}

function parseNameStatusOutput(output: string): readonly ChangedFile[] {
  return output
    .split(/\r?\n/u)
    .map((line) => parseNameStatusLine(line))
    .filter((entry): entry is ChangedFile => entry !== null);
}

function untrackedFiles(cwd: string): readonly ChangedFile[] {
  const listed = runGit(cwd, ["ls-files", "--others", "--exclude-standard"]);
  if (!listed.ok || listed.stdout === "") {
    return [];
  }
  return listed.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((filePath) => ({ path: filePath, status: "A" }));
}

function committedChanges(cwd: string, baseRef: string): readonly ChangedFile[] {
  if (baseRef === "HEAD") {
    return [];
  }
  return parseNameStatusOutput(runGit(cwd, ["diff", "--name-status", `${baseRef}...HEAD`]).stdout);
}

function collectChangedFiles(cwd: string, baseRef: string): readonly ChangedFile[] {
  const staged = parseNameStatusOutput(runGit(cwd, ["diff", "--cached", "--name-status"]).stdout);
  const unstaged = parseNameStatusOutput(runGit(cwd, ["diff", "--name-status"]).stdout);
  return [...committedChanges(cwd, baseRef), ...staged, ...unstaged, ...untrackedFiles(cwd)];
}

const PORCELAIN_ARGS = [
  "status",
  "--porcelain",
  "--",
  ".",
  ":(exclude).scratch",
  ":(exclude).verification-evidence",
] as const;

function cleanHeadSha(cwd: string): string | null {
  const status = runGit(cwd, PORCELAIN_ARGS);
  if (!status.ok || status.stdout !== "") {
    return null;
  }
  const head = runGit(cwd, ["rev-parse", "HEAD"]);
  if (!head.ok || head.stdout === "") {
    return null;
  }
  return head.stdout;
}

function isAncestorOfHead(cwd: string, sha: string): boolean {
  return runGit(cwd, ["merge-base", "--is-ancestor", sha, "HEAD"]).ok;
}

export {
  cleanHeadSha,
  collectChangedFiles,
  defaultBaseRef,
  isAncestorOfHead,
  readSimChangedStamp,
  readSimStamp,
  readTestChangedStamp,
  readTestStamp,
  writeSimChangedStamp,
  writeSimStamp,
  writeTestChangedStamp,
  writeTestStamp,
};
export type { ChangedFile };
