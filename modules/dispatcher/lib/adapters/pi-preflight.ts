import { cwd as currentWorkingDirectory } from "node:process";
import { once } from "node:events";
import { spawn } from "node:child_process";

const PWSH_QUOTES = /['‘’‚‛]/gu;
const ZERO = 0;
const ONE = 1;
const MIN_COLUMNS = 2;
const FIRST_COL = 0;
const SECOND_COL = 1;

type Environment = Readonly<Record<string, string | undefined>>;

interface CommandCapture {
  readonly code: number | null;
  readonly stderr: string;
  readonly stdout: string;
}

interface CaptureInput {
  readonly args: readonly string[];
  readonly command: string;
  readonly cwd: string | null;
  readonly env: Environment;
}

interface RequestedModel {
  readonly modelName: string;
  readonly provider: string | null;
}

interface PreflightInput {
  readonly cwd: string | null;
  readonly env: Environment;
  readonly model: string | null;
  readonly piCommand: string;
  readonly pwshCommand: string;
}

function quotePwsh(text: string): string {
  return `'${text.replaceAll(PWSH_QUOTES, (quote) => `${quote}${quote}`)}'`;
}

function captureStream(stream: Readonly<NodeJS.ReadableStream>): () => string {
  const chunks: string[] = [];
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    chunks.push(chunk);
  });
  return () => chunks.join("");
}

function numericCode(raw: unknown): number | null {
  if (typeof raw === "number") {
    return raw;
  }
  return null;
}

async function runCommandCapture(input: CaptureInput): Promise<CommandCapture> {
  const child = spawn(input.command, [...input.args], {
    cwd: input.cwd ?? currentWorkingDirectory(),
    env: input.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const readStdout = captureStream(child.stdout);
  const readStderr = captureStream(child.stderr);
  const closed: readonly unknown[] = await once(child, "close");
  return { code: numericCode(closed[ZERO]), stderr: readStderr(), stdout: readStdout() };
}

function stripThinking(modelPart: string): string {
  const colon = modelPart.indexOf(":");
  if (colon <= ZERO) {
    return modelPart;
  }
  return modelPart.slice(ZERO, colon);
}

function parseRequestedModel(raw: string): RequestedModel {
  const trimmed = raw.trim();
  const slash = trimmed.indexOf("/");
  if (slash > ZERO && slash < trimmed.length - ONE) {
    return {
      modelName: stripThinking(trimmed.slice(slash + ONE)),
      provider: trimmed.slice(ZERO, slash),
    };
  }
  return { modelName: stripThinking(trimmed), provider: null };
}

function matchesColumns(rowProvider: string, rowModel: string, wanted: RequestedModel): boolean {
  if (rowProvider === "provider" && rowModel === "model") {
    return false;
  }
  if (wanted.provider === null) {
    return rowModel === wanted.modelName;
  }
  return rowProvider === wanted.provider && rowModel === wanted.modelName;
}

function rowMatchesModel(rawLine: string, wanted: RequestedModel): boolean {
  const cols = rawLine.trim().split(/\s+/u);
  if (cols.length < MIN_COLUMNS) {
    return false;
  }
  return matchesColumns(cols[FIRST_COL] ?? "", cols[SECOND_COL] ?? "", wanted);
}

function matchesListedModel(output: string, requestedModel: string): boolean {
  const wanted = parseRequestedModel(requestedModel);
  return output.split(/\r?\n/u).some((line) => rowMatchesModel(line, wanted));
}

async function assertModelListed(input: PreflightInput, model: string): Promise<void> {
  const listed = await runCommandCapture({
    args: ["-NoLogo", "-NoProfile", "-Command", `& ${quotePwsh(input.piCommand)} --list-models`],
    command: input.pwshCommand,
    cwd: input.cwd,
    env: input.env,
  });
  if (listed.code !== ZERO) {
    throw new Error(listed.stderr.trim() || `${input.piCommand} --list-models failed`);
  }
  if (!matchesListedModel(listed.stdout, model)) {
    throw new Error(`model "${model}" not available or provider not logged in`);
  }
}

async function runPiPreflight(input: PreflightInput): Promise<void> {
  const resolved = await runCommandCapture({
    args: [
      "-NoLogo",
      "-NoProfile",
      "-Command",
      `if (-not (Get-Command ${quotePwsh(input.piCommand)} -ErrorAction SilentlyContinue)) { exit 1 }`,
    ],
    command: input.pwshCommand,
    cwd: input.cwd,
    env: input.env,
  });
  if (resolved.code !== ZERO) {
    throw new Error(`${input.piCommand} not found`);
  }
  if (input.model !== null && input.model.trim() !== "") {
    await assertModelListed(input, input.model);
  }
}

export { matchesListedModel, quotePwsh, runPiPreflight };
export type { Environment, PreflightInput };
