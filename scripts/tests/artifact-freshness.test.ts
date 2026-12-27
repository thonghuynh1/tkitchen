import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { checkArtifactFreshness } from "../artifact-freshness.ts";
import { createHash } from "node:crypto";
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

function writeArtifact(dir: string, payload: Readonly<Record<string, unknown>>): string {
  const artifact = path.join(dir, ".verification-evidence/receipt.json");
  mkdirSync(path.dirname(artifact), { recursive: true });
  writeFileSync(artifact, JSON.stringify(payload), "utf8");
  return artifact;
}

function setupTwoCommitRepo(dir: string): {
  readonly aHash: string;
  readonly headSha: string;
  readonly oldSha: string;
} {
  spawnSync("git", ["init", "-q"], { cwd: dir });
  const oldSha = gitCommit(dir, "modules/a.ts", "export const a = 1;\n");
  const headSha = gitCommit(dir, "modules/a.ts", "export const a = 2;\n");
  const aHash = createHash("sha256").update("export const a = 2;\n").digest("hex");
  return { aHash, headSha, oldSha };
}

it("accepts fresh artifacts and flags stale HEAD or mutated input hashes", { timeout: 15_000 }, () => {
  expect.hasAssertions();
  const dir = mkdtempSync(path.join(tmpdir(), "artifact-fresh-"));
  try {
    const { aHash, headSha, oldSha } = setupTwoCommitRepo(dir);
    const artifact = writeArtifact(dir, { headSha, inputHashes: { "modules/a.ts": aHash } });
    expect(checkArtifactFreshness(dir, artifact).fresh).toBe(true);
    expect(checkArtifactFreshness(dir, writeArtifact(dir, { headSha: oldSha })).reason).toContain("STALE:");
    expect(
      checkArtifactFreshness(dir, writeArtifact(dir, { headSha, inputHashes: { "modules/a.ts": "badhash" } })).fresh,
    ).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
