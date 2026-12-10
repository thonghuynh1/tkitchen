import type { RunHandle, RunLauncher, RunLiveness, RunSpec } from "../contract.ts";
import { cwd as currentWorkingDirectory, env as hostEnv, kill as killProcess, platform } from "node:process";
import { Buffer } from "node:buffer";
import type { StoredSessionReader } from "./stored-session-file.ts";
import { mkdir } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { spawn } from "node:child_process";
import { writeStoredSessionFile } from "./stored-session-file.ts";

const PWSH_QUOTES = /['‘’‚‛]/gu;
const NOT_PERMITTED = "EPERM";
const NO_PROCESS = 0;
const EXISTENCE_CHECK = 0;
const ZERO = 0;
const ONE = 1;
const TWO = 2;

type Environment = Readonly<Record<string, string | undefined>>;

interface TerminalLaunch {
  readonly args: readonly string[];
  readonly command: string;
  readonly cwd: string | null;
  readonly env: Environment;
  readonly sessionDir: string;
}

interface DetachedStart {
  readonly args: readonly string[];
  readonly command: string;
  readonly cwd: string | null;
  readonly env: Environment;
  readonly visible: boolean;
}

interface LocalTerminalPiOptions {
  readonly cwd?: string;
  readonly env?: Environment;
  readonly piCommand?: string;
  readonly probeProcess?: (pid: number) => RunLiveness;
  readonly pwshCommand?: string;
  readonly sessionRoot: string;
  readonly startDetached?: (start: DetachedStart) => Promise<number>;
  readonly storedSession?: StoredSessionReader;
}

function quotePwsh(text: string): string {
  return `'${text.replaceAll(PWSH_QUOTES, (quote) => `${quote}${quote}`)}'`;
}

function resumeWords(resumeFile: string | null): readonly string[] {
  if (resumeFile === null) {
    return [];
  }
  return ["--session", quotePwsh(resumeFile)];
}

function modelWords(spec: RunSpec): readonly string[] {
  if (spec.model === null || spec.model.trim() === "") {
    return [];
  }
  return ["--model", quotePwsh(spec.model)];
}

interface ScriptSpec {
  readonly piCommand: string;
  readonly resumeFile: string | null;
  readonly sessionDir: string;
  readonly spec: RunSpec;
}

function piScript(input: ScriptSpec): string {
  return [
    `& ${quotePwsh(input.piCommand)}`,
    "--session-dir",
    quotePwsh(input.sessionDir),
    ...modelWords(input.spec),
    "--tools",
    quotePwsh(input.spec.tools.join(",")),
    ...resumeWords(input.resumeFile),
    quotePwsh(input.spec.prompt),
  ].join(" ");
}

function buildLaunchWithResume(
  spec: RunSpec,
  options: LocalTerminalPiOptions,
  resumeFile: string | null,
): TerminalLaunch {
  const sessionDir = path.join(options.sessionRoot, spec.runId);
  const script = piScript({
    piCommand: options.piCommand ?? "pi",
    resumeFile,
    sessionDir,
    spec,
  });
  return {
    args: ["-NoLogo", "-NoProfile", "-Command", script],
    command: options.pwshCommand ?? "pwsh",
    cwd: options.cwd ?? null,
    env: {
      ...(options.env ?? hostEnv),
      TK_EXECUTOR: "pi",
      TK_PLAN_ID: spec.planId,
      TK_RUN_TOKEN: spec.token,
      TK_SESSION_DIR: sessionDir,
      TK_URL: spec.tkUrl,
      WORK_ID: spec.workId,
    },
    sessionDir,
  };
}

function buildTerminalLaunch(spec: RunSpec, options: LocalTerminalPiOptions): TerminalLaunch {
  return buildLaunchWithResume(spec, options, spec.resumeFrom);
}

function encodeCommandArgs(args: readonly string[]): readonly string[] {
  const lastIndex = args.length - ONE;
  const flagIndex = args.length - TWO;
  if (flagIndex >= ZERO && args[flagIndex] === "-Command") {
    const script = args[lastIndex] ?? "";
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    return [...args.slice(ZERO, flagIndex), "-EncodedCommand", encoded];
  }
  return args;
}

function startProcessScript(command: string, args: readonly string[], workingDir: string): string {
  const quotedArgs = encodeCommandArgs(args).map((arg) => quotePwsh(arg));
  let argClause = "";
  if (quotedArgs.length > ZERO) {
    argClause = ` -ArgumentList @(${quotedArgs.join(",")})`;
  }
  return `(Start-Process -FilePath ${quotePwsh(command)}${argClause} -WorkingDirectory ${quotePwsh(workingDir)} -PassThru).Id`;
}

function parseLaunchedPid(stdout: string, command: string): number {
  const pid = Number(stdout.trim());
  if (!Number.isSafeInteger(pid) || pid <= NO_PROCESS) {
    throw new TypeError(`${command} started without a process id`);
  }
  return pid;
}

function captureText(stream: Readonly<NodeJS.ReadableStream>): () => string {
  const chunks: string[] = [];
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    chunks.push(chunk);
  });
  return () => chunks.join("");
}

async function startVisibleWindows(start: DetachedStart): Promise<number> {
  const workingDir = start.cwd ?? currentWorkingDirectory();
  const child = spawn(
    start.command,
    ["-NoLogo", "-NoProfile", "-Command", startProcessScript(start.command, start.args, workingDir)],
    {
      cwd: workingDir,
      env: start.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const readStdout = captureText(child.stdout);
  const readStderr = captureText(child.stderr);
  const closed = await once(child, "close");
  if (closed[ZERO] !== ZERO) {
    const detail = readStderr().trim();
    throw new Error(detail || `${start.command} failed to open visible terminal`);
  }
  return parseLaunchedPid(readStdout(), start.command);
}

async function startDetached(start: DetachedStart): Promise<number> {
  if (platform === "win32" && start.visible) {
    return startVisibleWindows(start);
  }
  const child = spawn(start.command, [...start.args], {
    cwd: start.cwd ?? currentWorkingDirectory(),
    detached: true,
    env: start.env,
    stdio: "ignore",
    windowsHide: !start.visible,
  });
  await once(child, "spawn");
  child.unref();
  if (typeof child.pid !== "number") {
    throw new TypeError(`${start.command} started without a process id`);
  }
  return child.pid;
}

function probeProcess(pid: number): RunLiveness {
  try {
    killProcess(pid, EXISTENCE_CHECK);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === NOT_PERMITTED) {
      return "running";
    }
    return "exited";
  }
  return "running";
}

class LocalTerminalPiLauncher implements RunLauncher {
  private readonly options: LocalTerminalPiOptions;

  public constructor(options: LocalTerminalPiOptions) {
    this.options = options;
  }

  private async resolveResumeFile(sessionDir: string, spec: RunSpec): Promise<string | null> {
    if (spec.resumeFrom === null) {
      return null;
    }
    return writeStoredSessionFile(sessionDir, spec.resumeFrom, this.options.storedSession);
  }

  public async startRun(spec: RunSpec): Promise<RunHandle> {
    const sessionDir = path.join(this.options.sessionRoot, spec.runId);
    await mkdir(sessionDir, { recursive: true });
    const resumeFile = await this.resolveResumeFile(sessionDir, spec);
    const launch = buildLaunchWithResume(spec, this.options, resumeFile);
    const begin = this.options.startDetached ?? startDetached;
    const pid = await begin({
      args: launch.args,
      command: launch.command,
      cwd: launch.cwd,
      env: launch.env,
      visible: true,
    });
    return { handle: String(pid) };
  }

  public async checkRun(handle: string): Promise<RunLiveness> {
    const pid = Number(handle);
    if (!Number.isSafeInteger(pid) || pid <= NO_PROCESS) {
      return "exited";
    }
    return (this.options.probeProcess ?? probeProcess)(pid);
  }
}

export { LocalTerminalPiLauncher, buildTerminalLaunch, startDetached };
export type { DetachedStart, LocalTerminalPiOptions, TerminalLaunch };
