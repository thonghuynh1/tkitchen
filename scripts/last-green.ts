import { spawnSync } from "node:child_process";

const SUCCESS = 0;

function runGit(cwd: string, args: readonly string[]): { readonly ok: boolean; readonly stdout: string } {
  const outcome = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { ok: outcome.status === SUCCESS, stdout: outcome.stdout.trim() };
}

function commitDistanceToHead(cwd: string, sha: string): number | null {
  const exists = runGit(cwd, ["rev-parse", "--verify", "--quiet", sha]).ok;
  if (!exists || !runGit(cwd, ["merge-base", "--is-ancestor", sha, "HEAD"]).ok) {
    return null;
  }
  const outcome = runGit(cwd, ["rev-list", "--count", `${sha}..HEAD`]);
  if (!outcome.ok) {
    return null;
  }
  const count = Math.trunc(Number(outcome.stdout));
  if (Number.isNaN(count)) {
    return null;
  }
  return count;
}

function findClosestAncestorSha(cwd: string, candidates: readonly (string | null)[]): string | null {
  const unique = [...new Set(candidates.filter((sha): sha is string => sha !== null && sha !== ""))];
  let bestSha: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const sha of unique) {
    const distance = commitDistanceToHead(cwd, sha);
    if (distance !== null && distance < bestDistance) {
      bestDistance = distance;
      bestSha = sha;
    }
  }
  return bestSha;
}

export { findClosestAncestorSha };
