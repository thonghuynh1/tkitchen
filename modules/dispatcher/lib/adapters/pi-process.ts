import { kill as killProcess, platform } from "node:process";
import { readFile, readdir, stat } from "node:fs/promises";
import type { RunLiveness } from "../contract.ts";
import { once } from "node:events";
import path from "node:path";
import { spawn } from "node:child_process";

const EXIT_CODE_FILE = "exit-code";

interface TimedFile {
  readonly fullPath: string;
  readonly mtimeMs: number;
}

interface SessionArtifacts {
  readonly errorText: string | null;
  readonly exitCode: number | null;
}

async function readExitCode(sessionDir: string): Promise<number | null> {
  try {
    const raw = await readFile(path.join(sessionDir, EXIT_CODE_FILE), "utf8");
    const trimmed = raw.trim();
    const parsed = Number(trimmed);
    if (trimmed !== "" && Number.isSafeInteger(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonLine(line: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(line);
    if (isRecord(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function assistantPayload(entry: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> | null {
  if (entry["type"] === "message" && isRecord(entry["message"])) {
    const inner = entry["message"];
    if (inner["role"] === "assistant") {
      return inner;
    }
    return null;
  }
  if (entry["role"] === "assistant") {
    return entry;
  }
  return null;
}

function errorFromAssistant(assistant: Readonly<Record<string, unknown>>): string | null {
  const errorDetail = assistant["errorMessage"];
  if (assistant["stopReason"] === "error" && typeof errorDetail === "string" && errorDetail.trim() !== "") {
    return errorDetail.trim();
  }
  return null;
}

function lineAssistantError(rawLine: string): { readonly found: boolean; readonly text: string | null } {
  const entry = parseJsonLine(rawLine.trim());
  if (entry === null) {
    return { found: false, text: null };
  }
  const assistant = assistantPayload(entry);
  if (assistant === null) {
    return { found: false, text: null };
  }
  return { found: true, text: errorFromAssistant(assistant) };
}

function extractLastAssistantError(jsonlText: string): string | null {
  let lastError: string | null = null;
  for (const rawLine of jsonlText.split(/\r?\n/u)) {
    const parsed = lineAssistantError(rawLine);
    if (parsed.found) {
      lastError = parsed.text;
    }
  }
  return lastError;
}

async function statOrNull(fullPath: string): Promise<TimedFile | null> {
  try {
    const info = await stat(fullPath);
    return { fullPath, mtimeMs: info.mtimeMs };
  } catch {
    return null;
  }
}

async function listJsonlNames(sessionDir: string): Promise<readonly string[]> {
  try {
    const names = await readdir(sessionDir);
    return names.filter((name) => name.endsWith(".jsonl"));
  } catch {
    return [];
  }
}

function isNewer(candidate: TimedFile, current: TimedFile | null): boolean {
  return current === null || candidate.mtimeMs >= current.mtimeMs;
}

function latestFile(files: readonly (TimedFile | null)[]): string | null {
  let best: TimedFile | null = null;
  for (const item of files) {
    if (item !== null && isNewer(item, best)) {
      best = item;
    }
  }
  if (best === null) {
    return null;
  }
  return best.fullPath;
}

async function newestSessionFile(sessionDir: string): Promise<string | null> {
  const names = await listJsonlNames(sessionDir);
  const stats = await Promise.all(names.map(async (name) => statOrNull(path.join(sessionDir, name))));
  return latestFile(stats);
}

async function readSessionErrorText(sessionDir: string): Promise<string | null> {
  const newest = await newestSessionFile(sessionDir);
  if (newest === null) {
    return null;
  }
  try {
    const content = await readFile(newest, "utf8");
    return extractLastAssistantError(content);
  } catch {
    return null;
  }
}

async function readSessionArtifacts(sessionDir: string | null, liveness: RunLiveness): Promise<SessionArtifacts> {
  if (sessionDir === null) {
    return { errorText: null, exitCode: null };
  }
  const errorText = await readSessionErrorText(sessionDir);
  if (liveness === "exited") {
    return { errorText, exitCode: await readExitCode(sessionDir) };
  }
  return { errorText, exitCode: null };
}

async function stopWindowsTree(pid: number): Promise<boolean> {
  const child = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
    stdio: "ignore",
    windowsHide: true,
  });
  try {
    await once(child, "close");
    return true;
  } catch {
    return false;
  }
}

function stopPosixProcess(pid: number): boolean {
  try {
    killProcess(pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

async function stopProcessTree(pid: number): Promise<void> {
  if (platform === "win32") {
    await stopWindowsTree(pid);
    return;
  }
  stopPosixProcess(pid);
}

export { EXIT_CODE_FILE, extractLastAssistantError, readSessionArtifacts, stopProcessTree };
