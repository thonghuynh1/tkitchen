#!/usr/bin/env node
import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const EXIT_USAGE = 2;
const HOST_PATTERN = /^[a-z][a-z0-9-]*$/;

function envText(name: string): string | undefined {
  const raw = process.env[name];
  return raw === undefined || raw === "" ? undefined : raw;
}

function cloudflaredPath(): string {
  const configured = envText("TKITCHEN_CLOUDFLARED");
  if (configured !== undefined) return configured;
  const bundled = join(
    homedir(),
    ".cloudflared",
    "bin",
    process.platform === "win32" ? "cloudflared.exe" : "cloudflared",
  );
  return existsSync(bundled) ? bundled : "cloudflared";
}

function refuse(complaint: string): never {
  console.error(complaint);
  process.exit(EXIT_USAGE);
}

const host = envText("TKITCHEN_BOARD_HOST_NAME");
if (host === undefined) refuse("set TKITCHEN_BOARD_HOST_NAME in .env to this machine's tunnel host, alpha or beta");
if (!HOST_PATTERN.test(host)) refuse("TKITCHEN_BOARD_HOST_NAME needs lowercase letters, digits and dashes, like alpha");
const tokenFile = join(homedir(), ".cloudflared", "tkitchen-board-" + host + ".token");
if (!existsSync(tokenFile)) {
  refuse("no tunnel token at " + tokenFile + ": set up tunnel tkitchen-board-" + host + " on this machine first");
}

const boardMain = join(import.meta.dirname, "..", "modules", "cli", "lib", "adapters", "main.ts");
const board = spawn(process.execPath, [boardMain, "board", ...process.argv.slice(2)], { stdio: "inherit" });
const tunnel = spawn(cloudflaredPath(), ["tunnel", "--no-autoupdate", "run", "--token-file", tokenFile], {
  stdio: ["ignore", "ignore", "pipe"],
});

let connections = 0;
createInterface({ input: tunnel.stderr }).on("line", (line) => {
  if (line.includes("Registered tunnel connection")) {
    connections++;
    console.error("tunnel tkitchen-board-" + host + ": " + String(connections) + " connection(s) up");
  } else if (line.includes(" ERR ")) {
    console.error("tunnel: " + line);
  }
});

let stopping = false;
function stopAll(code: number): void {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of [board, tunnel]) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

function watch(child: ChildProcess, name: string): void {
  child.on("error", (error) => {
    console.error(name + " did not start: " + error.message);
    stopAll(1);
  });
  child.on("exit", (code) => {
    if (!stopping) console.error(name + " stopped; stopping the rest");
    stopAll(code ?? 1);
  });
}

watch(board, "board");
watch(tunnel, "tunnel");
process.on("SIGINT", () => stopAll(0));
process.on("SIGTERM", () => stopAll(0));
