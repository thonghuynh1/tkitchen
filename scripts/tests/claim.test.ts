import type { AcquireOutcome, AgentClaim } from "../claim.ts";
import { acquireClaim, listClaims, releaseClaim, renewClaim } from "../claim.ts";
import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const ONE = 1;
const TWO = 2;
const SHORT_TTL = 60;
const LONG_TTL = 240;
const START = Date.parse("2026-12-28T00:00:00.000Z");
const LATER = Date.parse("2026-12-28T03:00:00.000Z");

function createGitDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "claim-test-"));
  spawnSync("git", ["init", "-q"], { cwd: dir });
  return dir;
}

function seedOverlaps(dir: string): {
  readonly first: AcquireOutcome;
  readonly nonOverlap: AcquireOutcome;
  readonly overlap: AcquireOutcome;
} {
  const first = acquireClaim(dir, {
    agent: "codex-a",
    files: ["modules/plans/lib/move.ts", "./modules/cli/index.ts"],
    name: "task-1",
    nowMs: START,
    ttlMinutes: SHORT_TTL,
  });
  const overlap = acquireClaim(dir, {
    agent: "agy-b",
    files: ["modules/plans/lib/move.ts"],
    name: "task-2",
    nowMs: START,
    ttlMinutes: SHORT_TTL,
  });
  const nonOverlap = acquireClaim(dir, {
    agent: "agy-b",
    files: ["modules/other/index.ts"],
    name: "task-2",
    nowMs: START,
    ttlMinutes: SHORT_TTL,
  });
  return { first, nonOverlap, overlap };
}

it("acquires non-overlapping claims and rejects file overlap", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const dir = createGitDir();
  try {
    const { first, nonOverlap, overlap } = seedOverlaps(dir);
    expect(first.ok).toBe(true);
    expect(overlap.ok).toBe(false);
    expect(overlap.conflicts).toHaveLength(ONE);
    expect(nonOverlap.ok).toBe(true);
    expect(listClaims(dir, START)).toHaveLength(TWO);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

function seedLifecycle(dir: string): { readonly renewed: AgentClaim; readonly takeover: AcquireOutcome } {
  acquireClaim(dir, { agent: "a", files: ["a.ts"], name: "task-1", nowMs: START, ttlMinutes: SHORT_TTL });
  acquireClaim(dir, { agent: "b", files: ["b.ts"], name: "task-2", nowMs: START, ttlMinutes: SHORT_TTL });
  const renewed = renewClaim(dir, { name: "task-1", nowMs: START, ttlMinutes: LONG_TTL });
  const takeover = acquireClaim(dir, {
    agent: "c",
    files: ["b.ts"],
    name: "task-3",
    nowMs: LATER,
    ttlMinutes: SHORT_TTL,
  });
  return { renewed, takeover };
}

it("renews, auto-expires stale claims for takeover, and releases cleanly", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const dir = createGitDir();
  try {
    const { renewed, takeover } = seedLifecycle(dir);
    expect(renewed.expiresAt).toBe("2026-12-28T04:00:00.000Z");
    expect(listClaims(dir, LATER).map((entry) => entry.name)).toStrictEqual(["task-1", "task-3"]);
    expect(takeover.ok).toBe(true);
    expect(releaseClaim(dir, "task-1")).toBe(true);
    expect(releaseClaim(dir, "task-1")).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
