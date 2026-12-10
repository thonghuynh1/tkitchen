import type { RunId, StoredSessionFacts } from "../../plans/index.ts";
import { PLAN_LOOP } from "../../plans/index.ts";

const ZERO = 0;
const POSITIVE_INT = /^\d+$/u;

function parsePositiveInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!POSITIVE_INT.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= ZERO) {
    return null;
  }
  return parsed;
}

function resolveResumeCap(raw: string | undefined): number {
  if (typeof raw !== "string") {
    return PLAN_LOOP.resumeCapTokens;
  }
  const parsed = parsePositiveInt(raw);
  if (parsed === null || parsed >= PLAN_LOOP.resumeCapTokens) {
    return PLAN_LOOP.resumeCapTokens;
  }
  return parsed;
}

function isWithinCap(contextTokens: number | null, capTokens: number): boolean {
  if (capTokens <= ZERO || contextTokens === null) {
    return false;
  }
  return contextTokens >= ZERO && contextTokens < capTokens;
}

function chooseResume(last: StoredSessionFacts | null, program: string, capTokens: number): RunId | null {
  if (last === null || last.executor !== program) {
    return null;
  }
  if (!isWithinCap(last.contextTokens, capTokens)) {
    return null;
  }
  return last.runId;
}

export { chooseResume, resolveResumeCap };
