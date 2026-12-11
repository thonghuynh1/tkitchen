import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import type { Environment } from "./pi-preflight.ts";
import { ProcessCrash } from "../../../platform/index.ts";
import { execPath } from "node:process";
import path from "node:path";

const SHIM_DIR_NAME = "_bin";
const CMD_SHIM_NAME = "tkitchen.cmd";
const SH_SHIM_NAME = "tkitchen";
const EXECUTABLE_MODE = 0o755;
const FIRST_SEGMENT = 0;

interface ShimOptions {
  readonly binDir: string;
  readonly cliEntry?: string;
  readonly nodeExecPath?: string;
}

interface ShimFiles {
  readonly binDir: string;
  readonly cmdPath: string;
  readonly shPath: string;
}

function tkitchenShimDir(sessionRoot: string): string {
  return path.join(sessionRoot, SHIM_DIR_NAME);
}

function defaultCliEntry(): string {
  return path.resolve(import.meta.dirname, "../../../cli/lib/adapters/main.ts");
}

function findPathKey(env: Environment): string {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") {
      return key;
    }
  }
  return "PATH";
}

function joinPathValue(existing: string | undefined, dir: string): string {
  if (typeof existing !== "string" || existing === "") {
    return dir;
  }
  const first = existing.split(path.delimiter)[FIRST_SEGMENT];
  if (first === dir) {
    return existing;
  }
  return `${dir}${path.delimiter}${existing}`;
}

function prependPath(env: Environment, dir: string): Environment {
  const pathKey = findPathKey(env);
  const next: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() !== "path") {
      next[key] = value;
    }
  }
  next[pathKey] = joinPathValue(env[pathKey], dir);
  return next;
}

function quoteCmd(value: string): string {
  return `"${value.replaceAll("%", "%%")}"`;
}

function quoteSh(value: string): string {
  const posix = value.replaceAll("\\", "/");
  return `'${posix.replaceAll("'", String.raw`'\''`)}'`;
}

function cmdShimContent(nodePath: string, cliEntry: string): string {
  return `@echo off\r\n${quoteCmd(nodePath)} ${quoteCmd(cliEntry)} %*\r\n`;
}

function shShimContent(nodePath: string, cliEntry: string): string {
  return `#!/bin/sh\nexec ${quoteSh(nodePath)} ${quoteSh(cliEntry)} "$@"\n`;
}

async function readIfPresent(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    return null;
  }
}

async function writeIfChanged(filePath: string, content: string): Promise<void> {
  const existing = await readIfPresent(filePath);
  if (existing === content) {
    return;
  }
  await writeFile(filePath, content, "utf8");
}

async function ensureTkitchenShim(options: ShimOptions): Promise<ShimFiles> {
  const nodePath = options.nodeExecPath ?? execPath;
  const cliEntry = options.cliEntry ?? defaultCliEntry();
  const cmdPath = path.join(options.binDir, CMD_SHIM_NAME);
  const shPath = path.join(options.binDir, SH_SHIM_NAME);
  await mkdir(options.binDir, { recursive: true });
  await writeIfChanged(cmdPath, cmdShimContent(nodePath, cliEntry));
  await writeIfChanged(shPath, shShimContent(nodePath, cliEntry));
  await chmod(shPath, EXECUTABLE_MODE);
  return { binDir: options.binDir, cmdPath, shPath };
}

async function ensureRunWorkspace(sessionDir: string, sessionRoot: string, cliEntry?: string): Promise<ShimFiles> {
  await mkdir(sessionDir, { recursive: true });
  const binDir = tkitchenShimDir(sessionRoot);
  if (typeof cliEntry === "string") {
    return ensureTkitchenShim({ binDir, cliEntry });
  }
  return ensureTkitchenShim({ binDir });
}

export { ensureRunWorkspace, prependPath, tkitchenShimDir };
