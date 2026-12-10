import { readFile, readdir, stat } from "node:fs/promises";
import { gzip } from "node:zlib";
import path from "node:path";
import { promisify } from "node:util";

const gzipAsync = promisify(gzip);

const ZERO = 0;
const EMPTY_LENGTH = 0;
const JSONL_EXT = ".jsonl";

interface DiscoveredSession {
  readonly contextTokens: number;
  readonly gzipBytes: Buffer;
  readonly model: string;
  readonly sessionKey: string;
}

interface CandidateFile {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly name: string;
}

interface ParsedFacts {
  readonly contextTokens: number;
  readonly model: string;
  readonly sessionKey: string | null;
}

function isObjectRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  return trimmed;
}

function nonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < ZERO) {
    return null;
  }
  return value;
}

function usageTokensOf(container: unknown): number | null {
  if (!isObjectRecord(container)) {
    return null;
  }
  const { usage } = container;
  if (!isObjectRecord(usage)) {
    return null;
  }
  return nonNegativeInt(usage["totalTokens"]);
}

function totalTokensFromEntry(entry: Readonly<Record<string, unknown>>): number | null {
  const fromPayload = usageTokensOf(entry["message"]);
  if (fromPayload !== null) {
    return fromPayload;
  }
  const fromUsage = usageTokensOf(entry);
  if (fromUsage !== null) {
    return fromUsage;
  }
  return nonNegativeInt(entry["totalTokens"]);
}

function modelFromChange(entry: Readonly<Record<string, unknown>>): string | null {
  const modelKey = nonEmptyString(entry["modelId"]);
  if (modelKey === null) {
    return null;
  }
  const provider = nonEmptyString(entry["provider"]);
  if (provider === null) {
    return modelKey;
  }
  return `${provider}/${modelKey}`;
}

function nextSessionKey(facts: ParsedFacts, entry: Readonly<Record<string, unknown>>): string | null {
  if (entry["type"] === "session" && facts.sessionKey === null) {
    return nonEmptyString(entry["id"]);
  }
  return facts.sessionKey;
}

function nextModel(facts: ParsedFacts, entry: Readonly<Record<string, unknown>>): string {
  if (entry["type"] === "model_change") {
    return modelFromChange(entry) ?? facts.model;
  }
  return facts.model;
}

function applyEntryFacts(facts: ParsedFacts, entry: Readonly<Record<string, unknown>>): ParsedFacts {
  return {
    contextTokens: totalTokensFromEntry(entry) ?? facts.contextTokens,
    model: nextModel(facts, entry),
    sessionKey: nextSessionKey(facts, entry),
  };
}

function parseJsonLine(line: string): Readonly<Record<string, unknown>> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    if (isObjectRecord(parsed)) {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function parseSessionFacts(text: string, fallbackKey: string): Omit<DiscoveredSession, "gzipBytes"> {
  let facts: ParsedFacts = { contextTokens: ZERO, model: "unknown", sessionKey: null };
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (trimmed !== "") {
      const entry = parseJsonLine(trimmed);
      if (entry !== null) {
        facts = applyEntryFacts(facts, entry);
      }
    }
  }
  return {
    contextTokens: facts.contextTokens,
    model: facts.model,
    sessionKey: facts.sessionKey ?? fallbackKey,
  };
}

async function readCandidate(sessionDir: string, name: string): Promise<CandidateFile | null> {
  const filePath = path.join(sessionDir, name);
  try {
    const info = await stat(filePath);
    if (info.isFile()) {
      return { filePath, mtimeMs: info.mtimeMs, name };
    }
  } catch {
    return null;
  }
  return null;
}

async function listJsonlCandidates(sessionDir: string): Promise<readonly CandidateFile[]> {
  try {
    const allNames = await readdir(sessionDir);
    const names = allNames.filter((name) => name.endsWith(JSONL_EXT));
    const entries = await Promise.all(names.map(async (name) => readCandidate(sessionDir, name)));
    return entries.filter((entry): entry is CandidateFile => entry !== null);
  } catch {
    return [];
  }
}

function pickNewest(candidates: readonly CandidateFile[]): CandidateFile | null {
  if (candidates.length === EMPTY_LENGTH) {
    return null;
  }
  const [newest] = candidates.toSorted((left, right) => {
    if (right.mtimeMs !== left.mtimeMs) {
      return right.mtimeMs - left.mtimeMs;
    }
    return right.name.localeCompare(left.name);
  });
  return newest ?? null;
}

async function discoverSessionFile(sessionDir: string): Promise<DiscoveredSession | null> {
  const newest = pickNewest(await listJsonlCandidates(sessionDir));
  if (newest === null) {
    return null;
  }
  const rawBytes = await readFile(newest.filePath);
  const fallbackKey = path.basename(newest.name, JSONL_EXT);
  const facts = parseSessionFacts(rawBytes.toString("utf8"), fallbackKey);
  return {
    ...facts,
    gzipBytes: await gzipAsync(rawBytes),
  };
}

export { discoverSessionFile };
