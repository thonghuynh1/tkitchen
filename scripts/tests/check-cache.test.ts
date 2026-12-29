import {
  cacheDirFor,
  collectRepoSnapshot,
  computeBucketFingerprint,
  computeCodeFingerprint,
  hasCachedPass,
  isCodePath,
  isDocOnlyPath,
  isScratchPath,
  recordCachedPass,
} from "../check-cache.ts";
import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

function gitCommit(dir: string, file: string, content: string): string {
  const full = path.join(dir, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  spawnSync("git", ["add", file], { cwd: dir });
  spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", file], {
    cwd: dir,
  });
  return spawnSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).stdout.trim();
}

function setupRepo(dir: string): void {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  gitCommit(dir, "package.json", '{"name":"demo"}\n');
  gitCommit(dir, "app/modules/tasks/lib/service.ts", "export const v = 1;\n");
  gitCommit(dir, "src/app.tsx", "export const App = () => null;\n");
  gitCommit(dir, "lint/rules/demo.js", "export default {};\n");
  gitCommit(dir, "api/http.api.md", "# api\n");
  gitCommit(dir, "docs/guide.md", "# guide\n");
}

function bucketHashes(dir: string): Readonly<Record<string, string>> {
  const snapshot = collectRepoSnapshot(dir);
  return {
    canaries: computeBucketFingerprint(snapshot, { bucket: "canaries", step: "canaries" }).hash,
    code: computeBucketFingerprint(snapshot, { bucket: "code", step: "tests:full" }).hash,
    format: computeBucketFingerprint(snapshot, { bucket: "all-non-scratch", step: "format" }).hash,
    web: computeBucketFingerprint(snapshot, { bucket: "web", step: "web" }).hash,
  };
}

it("classifies scratch and doc-only paths without excluding contract files", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect([isScratchPath(".scratch/plan.md"), isScratchPath(".verification-evidence/run.json")]).toStrictEqual([
    true,
    true,
  ]);
  expect([isDocOnlyPath("docs/guide.md"), isDocOnlyPath("README.md"), isDocOnlyPath("api/http.api.md")]).toStrictEqual([
    true,
    true,
    false,
  ]);
  expect([
    isCodePath("api/http.api.md"),
    isCodePath("unknown-dir/file.ts"),
    isCodePath("GLOSSARY.md", { extraCodeFiles: ["GLOSSARY.md"] }),
  ]).toStrictEqual([true, true, true]);
});

function checkDocsAndScratchHashes(dir: string): {
  readonly afterDoc: Readonly<Record<string, string>>;
  readonly afterScratch: Readonly<Record<string, string>>;
  readonly base: Readonly<Record<string, string>>;
} {
  setupRepo(dir);
  const base = bucketHashes(dir);
  gitCommit(dir, ".scratch/notes.md", "brainstorm\n");
  const afterScratch = bucketHashes(dir);
  gitCommit(dir, "docs/guide.md", "# updated guide\n");
  return { afterDoc: bucketHashes(dir), afterScratch, base };
}

it("keeps all hashes stable across scratch commits and only busts format on doc edits", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "check-cache-docs-"));
  try {
    const { afterDoc, afterScratch, base } = checkDocsAndScratchHashes(dir);
    expect(afterScratch).toStrictEqual(base);
    expect([afterDoc["canaries"], afterDoc["code"], afterDoc["web"]]).toStrictEqual([
      base["canaries"],
      base["code"],
      base["web"],
    ]);
    expect(afterDoc["format"]).not.toBe(base["format"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

it("busts code hash on module edits without busting canaries hash", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "check-cache-code-"));
  try {
    setupRepo(dir);
    const base = bucketHashes(dir);
    gitCommit(dir, "app/modules/tasks/lib/service.ts", "export const v = 2;\n");
    const afterCode = bucketHashes(dir);
    expect(afterCode["code"]).not.toBe(base["code"]);
    expect(afterCode["canaries"]).toBe(base["canaries"]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

function checkDirtyBehavior(dir: string): readonly [boolean, boolean, boolean, boolean] {
  setupRepo(dir);
  const clean = computeCodeFingerprint(dir);
  recordCachedPass(dir, "tests:full", clean.hash);
  const hitClean = hasCachedPass(dir, "tests:full", clean.hash);
  writeFileSync(path.join(dir, "app/modules/tasks/lib/service.ts"), "export const v = 99;\n", "utf8");
  const dirty = computeCodeFingerprint(dir);
  return [clean.clean, hitClean, dirty.clean, hasCachedPass(dir, "tests:full", dirty.hash)];
}

it("detects dirty working-tree files and stores passes in git common dir", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "check-cache-dirty-"));
  try {
    expect(checkDirtyBehavior(dir)).toStrictEqual([true, true, false, false]);
    expect(cacheDirFor(dir)).toContain(path.join(".git", "check-cache"));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
