import { LocalTerminalPiLauncher, startDetached } from "../adapters.ts";
import { expect, it } from "vitest";
import type { DetachedStart } from "../adapters.ts";
import { ONE } from "./ids.ts";
import type { RunCheck } from "../index.ts";
import { specOf } from "./spec-of.ts";

const { mkdtemp, readFile, rm, stat, writeFile } = process.getBuiltinModule("node:fs/promises");
const nodeStreams = process.getBuiltinModule("node:events");
const { env } = process;
const { spawn } = process.getBuiltinModule("node:child_process");
const { setTimeout: pause } = process.getBuiltinModule("node:timers/promises");
const { tmpdir } = process.getBuiltinModule("node:os");
const path = process.getBuiltinModule("node:path");

const PID = 4242;
const EXIT_CODE_SEVEN = 7;
const WAIT_ATTEMPTS = 60;
const WAIT_MS = 100;
const RETRIES = 3;

async function inScratch(body: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(tmpdir(), "tkitchen-launcher-"));
  try {
    await body(root);
  } finally {
    await rm(root, { force: true, maxRetries: RETRIES, recursive: true });
  }
}

function scriptOf(args: readonly string[]): string {
  return String(args[args.length - ONE]);
}

async function exitedPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  await nodeStreams.once(child, "exit");
  return Number(child.pid);
}

async function waitUntilExited(
  launcher: LocalTerminalPiLauncher,
  handle: string,
  attemptsLeft: number,
): Promise<RunCheck> {
  const checked = await launcher.checkRun(handle);
  if (checked.liveness === "exited" || attemptsLeft <= ONE) {
    return checked;
  }
  await pause(WAIT_MS);
  return waitUntilExited(launcher, handle, attemptsLeft - ONE);
}

it(
  "starts a visible window, makes the session dir and returns the process id as the handle",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await inScratch(async (root) => {
      const starts: DetachedStart[] = [];
      const launcher = new LocalTerminalPiLauncher({
        sessionRoot: root,
        startDetached: async (start): Promise<number> => {
          starts.push(start);
          return PID;
        },
      });
      await expect(launcher.startRun(specOf())).resolves.toStrictEqual({ handle: String(PID) });
      expect(starts).toHaveLength(ONE);
      expect(starts.map((start) => start.visible)).toStrictEqual([true]);
      const made = await stat(path.join(root, "runlaunch00000001"));
      expect(made.isDirectory()).toBe(true);
    });
  },
);

it("passes a start failure to the caller", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inScratch(async (root) => {
    const launcher = new LocalTerminalPiLauncher({
      sessionRoot: root,
      startDetached: async (): Promise<number> => {
        throw new Error("spawn pwsh ENOENT");
      },
    });
    await expect(launcher.startRun(specOf())).rejects.toThrow("spawn pwsh ENOENT");
  });
});

const RUNNING = { errorText: null, exitCode: null, liveness: "running" };
const EXITED = { errorText: null, exitCode: null, liveness: "exited" };

it("tells a live process from one that has exited", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const launcher = new LocalTerminalPiLauncher({ sessionRoot: "/unused" });
  const deadPid = await exitedPid();
  await expect(launcher.checkRun(String(process.pid))).resolves.toStrictEqual(RUNNING);
  await expect(launcher.checkRun(String(deadPid))).resolves.toStrictEqual(EXITED);
});

it("treats a handle that is not a process id as exited", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const launcher = new LocalTerminalPiLauncher({ sessionRoot: "/unused" });
  await expect(launcher.checkRun("not-a-pid")).resolves.toStrictEqual(EXITED);
  await expect(launcher.checkRun("0")).resolves.toStrictEqual(EXITED);
});

it("startDetached returns the process id of a real child", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const pid = await startDetached({
    args: ["-e", "setTimeout(() => 0, 100)"],
    command: process.execPath,
    cwd: null,
    env,
    visible: false,
  });
  expect(pid).toBeGreaterThan(ONE);
});

async function waitForFile(filePath: string, attemptsLeft: number): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (attemptsLeft <= ONE) {
      throw error;
    }
    await pause(WAIT_MS);
    return waitForFile(filePath, attemptsLeft - ONE);
  }
}

it("startDetached rejects when the command does not exist", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const missing = startDetached({ args: [], command: "tkitchen-no-such-command", cwd: null, env, visible: false });
  await expect(missing).rejects.toThrow("ENOENT");
});

function atomicObservationScript(outFile: string): string {
  const tmp = `${outFile}.tmp`.replaceAll("'", "''");
  const dst = outFile.replaceAll("'", "''");
  return `@{ in = [Console]::IsInputRedirected; out = [Console]::IsOutputRedirected; args = @($args); plan = $env:TK_PLAN_ID; token = $env:TK_RUN_TOKEN; url = $env:TK_URL; work = $env:WORK_ID } | ConvertTo-Json -Compress | Set-Content -LiteralPath '${tmp}'; Move-Item -LiteralPath '${tmp}' -Destination '${dst}' -Force\n`;
}

it(
  "launches a visible pwsh window that invokes the stand-in with env and unredirected console",
  { timeout: 15_000 },
  async () => {
    expect.hasAssertions();
    await inScratch(async (root) => {
      const outFile = path.join(root, "observed.json");
      const standIn = path.join(root, "fake-pi.ps1");
      await writeFile(standIn, atomicObservationScript(outFile));
      const launcher = new LocalTerminalPiLauncher({ piCommand: standIn, sessionRoot: root });
      const { handle } = await launcher.startRun(specOf({ prompt: 'Check "quotes" and apostrophe\'s' }));
      expect(Number(handle)).toBeGreaterThan(ONE);
      const raw = await waitForFile(outFile, WAIT_ATTEMPTS);
      await waitUntilExited(launcher, handle, WAIT_ATTEMPTS);
      expect(JSON.parse(raw)).toMatchObject({
        in: false,
        out: false,
        plan: "plan-launch-0001",
        token: "secret-run-token",
        url: "http://127.0.0.1:4321",
        work: "work-launch-0001",
      });
      expect(raw).toContain(String.raw`Check \"quotes\" and apostrophe's`);
    });
  },
);

async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function firstStartScript(starts: readonly DetachedStart[]): string {
  const [first] = starts;
  if (!first) {
    throw new Error("expected a detached start");
  }
  return scriptOf(first.args);
}

function sessionReaderFor(expectedKey: string, bytes: Readonly<Uint8Array>): (key: string) => Uint8Array | null {
  return (key: string): Uint8Array | null => {
    if (key === expectedKey) {
      return new Uint8Array(bytes);
    }
    return null;
  };
}

function missingSessionReader(): null {
  return null;
}

it(
  "resumeFrom run id → stored session written to <sessionDir>/resume-<runId>.jsonl and `pi --session` names that file",
  { timeout: 10_000 },
  async () => {
    expect.hasAssertions();
    await inScratch(async (root) => {
      const starts: DetachedStart[] = [];
      const priorRunId = "runprior00000001";
      const sessionJsonl = '{"type":"session","version":3,"id":"sess-prior"}\n';
      const compressed = await gzipText(sessionJsonl);
      const launcher = new LocalTerminalPiLauncher({
        sessionRoot: root,
        startDetached: async (start): Promise<number> => {
          starts.push(start);
          return PID;
        },
        storedSession: sessionReaderFor(priorRunId, compressed),
      });
      await launcher.startRun(specOf({ resumeFrom: priorRunId }));
      const expectedFile = path.join(root, "runlaunch00000001", `resume-${priorRunId}.jsonl`);
      await expect(readFile(expectedFile, "utf8")).resolves.toBe(sessionJsonl);
      expect(starts).toHaveLength(ONE);
      expect(firstStartScript(starts)).toContain(`--session '${expectedFile}'`);
    });
  },
);

it("stored session missing → fresh, no --session", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inScratch(async (root) => {
    const starts: DetachedStart[] = [];
    const launcher = new LocalTerminalPiLauncher({
      sessionRoot: root,
      startDetached: async (start): Promise<number> => {
        starts.push(start);
        return PID;
      },
      storedSession: missingSessionReader,
    });
    await launcher.startRun(specOf({ resumeFrom: "runmissing000001" }));
    expect(starts).toHaveLength(ONE);
    expect(firstStartScript(starts)).not.toContain("--session '");
  });
});

it("checkRun reads exit-code and errorMessage from real pwsh wrapper", { timeout: 15_000 }, async () => {
  expect.hasAssertions();
  await inScratch(async (root) => {
    const standIn = path.join(root, "fake-pi-error.ps1");
    const line =
      '{"type":"message","message":{"role":"assistant","stopReason":"error","errorMessage":"OpenAI API error (401): invalid key"}}';
    await writeFile(
      standIn,
      `Set-Content -LiteralPath (Join-Path $env:TK_SESSION_DIR 'sess.jsonl') -Value '${line}'\nexit 7\n`,
    );
    const launcher = new LocalTerminalPiLauncher({ piCommand: standIn, sessionRoot: root });
    const { handle } = await launcher.startRun(specOf());
    await waitForFile(path.join(root, "runlaunch00000001", "exit-code"), WAIT_ATTEMPTS);
    const checked = await waitUntilExited(launcher, handle, WAIT_ATTEMPTS);
    expect(checked).toStrictEqual({
      errorText: "OpenAI API error (401): invalid key",
      exitCode: EXIT_CODE_SEVEN,
      liveness: "exited",
    });
  });
});

it("checkRun reads errorMessage while the process is still running", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  await inScratch(async (root) => {
    const launcher = new LocalTerminalPiLauncher({
      probeProcess: (): "running" => "running",
      sessionRoot: root,
      startDetached: async (): Promise<number> => PID,
    });
    const { handle } = await launcher.startRun(specOf());
    await writeFile(
      path.join(root, "runlaunch00000001", "live.jsonl"),
      '{"type":"message","message":{"role":"assistant","stopReason":"error","errorMessage":"HTTP 429 rate limit exceeded"}}\n',
    );
    await expect(launcher.checkRun(handle)).resolves.toStrictEqual({
      errorText: "HTTP 429 rate limit exceeded",
      exitCode: null,
      liveness: "running",
    });
  });
});

it("startRun pre-flight rejects missing pi before spawning a window", { timeout: 15_000 }, async () => {
  expect.hasAssertions();
  await inScratch(async (root) => {
    const launcher = new LocalTerminalPiLauncher({ piCommand: "tkitchen-no-such-pi-binary", sessionRoot: root });
    await expect(launcher.startRun(specOf())).rejects.toThrow("tkitchen-no-such-pi-binary not found");
  });
});
