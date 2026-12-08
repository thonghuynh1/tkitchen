import type { RunHandle, RunLauncher, RunLiveness, RunSpec } from "../contract.ts";
import { mkdir } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { spawn } from "node:child_process";

const PWSH_QUOTES = /['‘’‚‛]/gu;
const NOT_PERMITTED = "EPERM";
const NO_PROCESS = 0;
const EXISTENCE_CHECK = 0;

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
}

function quotePwsh(text: string): string {
  return `'${text.replaceAll(PWSH_QUOTES, (quote) => `${quote}${quote}`)}'`;
}

function resumeWords(spec: RunSpec): readonly string[] {
  if (spec.resumeFrom === null) {
    return [];
  }
  return ["--session", quotePwsh(spec.resumeFrom)];
}

function piScript(spec: RunSpec, piCommand: string, sessionDir: string): string {
  return [
    `& ${quotePwsh(piCommand)}`,
    "--session-dir",
    quotePwsh(sessionDir),
    "--tools",
    quotePwsh(spec.tools.join(",")),
    ...resumeWords(spec),
    quotePwsh(spec.prompt),
  ].join(" ");
}

function buildTerminalLaunch(spec: RunSpec, options: LocalTerminalPiOptions): TerminalLaunch {
  const sessionDir = path.join(options.sessionRoot, spec.runId);
  return {
    args: ["-NoLogo", "-NoProfile", "-Command", piScript(spec, options.piCommand ?? "pi", sessionDir)],
    command: options.pwshCommand ?? "pwsh",
    cwd: options.cwd ?? null,
    env: {
      ...options.env,
      TK_PLAN_ID: spec.planId,
      TK_RUN_TOKEN: spec.token,
      TK_URL: spec.tkUrl,
      WORK_ID: spec.workId,
    },
    sessionDir,
  };
}

async function startDetached(start: DetachedStart): Promise<number> {
  const child = spawn(start.command, [...start.args], {
    cwd: start.cwd ?? process.cwd(),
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
    process.kill(pid, EXISTENCE_CHECK);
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

  public async startRun(spec: RunSpec): Promise<RunHandle> {
    const launch = buildTerminalLaunch(spec, this.options);
    await mkdir(launch.sessionDir, { recursive: true });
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
