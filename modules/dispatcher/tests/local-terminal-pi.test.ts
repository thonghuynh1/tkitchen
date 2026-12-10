import { LocalTerminalPiLauncher, buildTerminalLaunch, startDetached } from "../adapters.ts";
import { NONE, ONE, THREE } from "./ids.ts";
import { expect, it } from "vitest";
import type { DetachedStart } from "../adapters.ts";
import { specOf } from "./spec-of.ts";

const { mkdtemp, readFile, rm, stat, writeFile } = process.getBuiltinModule("node:fs/promises");
const nodeStreams = process.getBuiltinModule("node:events");
const { env } = process;
const { spawn } = process.getBuiltinModule("node:child_process");
const { setTimeout: pause } = process.getBuiltinModule("node:timers/promises");
const { tmpdir } = process.getBuiltinModule("node:os");
const path = process.getBuiltinModule("node:path");

const PID = 4242;
const WAIT_ATTEMPTS = 60;
const WAIT_MS = 100;
const RETRIES = 3;
const SESSION = path.join("/runs", "runlaunch00000001");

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

it("opens pwsh on interactive pi with the session dir and the role tools", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const launch = buildTerminalLaunch(specOf(), { sessionRoot: "/runs" });
  expect(launch.command).toBe("pwsh");
  expect(launch.args.slice(NONE, THREE)).toStrictEqual(["-NoLogo", "-NoProfile", "-Command"]);
  expect(scriptOf(launch.args)).toBe(
    `& 'pi' --session-dir '${SESSION}' --tools 'read,bash' 'You are the implementer.'`,
  );
  expect(scriptOf(launch.args)).not.toContain("--print");
});

it(
  "hands the run its identity in the environment and keeps the token off the command line",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    const launch = buildTerminalLaunch(specOf(), { env: { PATH: "/bin" }, sessionRoot: "/runs" });
    expect(launch.env).toStrictEqual({
      PATH: "/bin",
      TK_EXECUTOR: "pi",
      TK_PLAN_ID: "plan-launch-0001",
      TK_RUN_TOKEN: "secret-run-token",
      TK_SESSION_DIR: SESSION,
      TK_URL: "http://127.0.0.1:4321",
      WORK_ID: "work-launch-0001",
    });
    expect(launch.args.join(" ")).not.toContain("secret-run-token");
  },
);

it("resumes a session only when the work names one", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const resumed = buildTerminalLaunch(specOf({ resumeFrom: "C:/sessions/old.jsonl" }), { sessionRoot: "/runs" });
  const fresh = buildTerminalLaunch(specOf(), { sessionRoot: "/runs" });
  expect(scriptOf(resumed.args)).toContain("--session 'C:/sessions/old.jsonl' 'You are");
  expect(scriptOf(fresh.args)).not.toContain("--session '");
});

it("doubles every single quote so a prompt cannot end the pwsh string", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const launch = buildTerminalLaunch(specOf({ prompt: "it's ‘odd’" }), { sessionRoot: "/runs" });
  expect(scriptOf(launch.args)).toContain("'it''s ‘‘odd’’'");
});

it("uses the commands and directory it was given", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const launch = buildTerminalLaunch(specOf(), {
    cwd: "C:/repo",
    piCommand: "pi-dev",
    pwshCommand: "pwsh-preview",
    sessionRoot: "/runs",
  });
  expect(launch.command).toBe("pwsh-preview");
  expect(launch.cwd).toBe("C:/repo");
  expect(scriptOf(launch.args)).toMatch(/^& 'pi-dev' /u);
});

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

it("tells a live process from one that has exited", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const launcher = new LocalTerminalPiLauncher({ sessionRoot: "/unused" });
  const deadPid = await exitedPid();
  await expect(launcher.checkRun(String(process.pid))).resolves.toBe("running");
  await expect(launcher.checkRun(String(deadPid))).resolves.toBe("exited");
});

it("treats a handle that is not a process id as exited", { timeout: 10_000 }, async () => {
  expect.hasAssertions();
  const launcher = new LocalTerminalPiLauncher({ sessionRoot: "/unused" });
  await expect(launcher.checkRun("not-a-pid")).resolves.toBe("exited");
  await expect(launcher.checkRun("0")).resolves.toBe("exited");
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

it("inherits the host environment when options.env is omitted", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const launch = buildTerminalLaunch(specOf(), { sessionRoot: "/runs" });
  expect(Object.keys(launch.env).some((key) => key.toLowerCase() === "path")).toBe(true);
  expect(launch.env["TK_RUN_TOKEN"]).toBe("secret-run-token");
});

it(
  "launches a visible pwsh window that invokes the stand-in with env and unredirected console",
  { timeout: 15_000 },
  async () => {
    expect.hasAssertions();
    await inScratch(async (root) => {
      const outFile = path.join(root, "observed.json");
      const standIn = path.join(root, "fake-pi.ps1");
      await writeFile(
        standIn,
        `@{ in = [Console]::IsInputRedirected; out = [Console]::IsOutputRedirected; args = @($args); plan = $env:TK_PLAN_ID; token = $env:TK_RUN_TOKEN; url = $env:TK_URL; work = $env:WORK_ID } | ConvertTo-Json -Compress | Set-Content -LiteralPath '${outFile.replaceAll("'", "''")}'\n`,
      );
      const launcher = new LocalTerminalPiLauncher({ piCommand: standIn, sessionRoot: root });
      const { handle } = await launcher.startRun(specOf({ prompt: 'Check "quotes" and apostrophe\'s' }));
      expect(Number(handle)).toBeGreaterThan(ONE);
      const raw = await waitForFile(outFile, WAIT_ATTEMPTS);
      const observed: unknown = JSON.parse(raw);
      expect(observed).toMatchObject({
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
