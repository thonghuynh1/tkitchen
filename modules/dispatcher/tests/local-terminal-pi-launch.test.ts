import { NONE, ONE, THREE } from "./ids.ts";
import { buildTerminalLaunch, tkitchenShimDir } from "../adapters.ts";
import { expect, it } from "vitest";
import { specOf } from "./spec-of.ts";

function scriptOf(args: readonly string[]): string {
  return String(args[args.length - ONE]);
}

function pathDelimiter(): string {
  if (process.platform === "win32") {
    return ";";
  }
  return ":";
}

it("opens pwsh on interactive pi with the session dir and the role tools", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const launch = buildTerminalLaunch(specOf(), { sessionRoot: "/runs" });
  expect(launch.command).toBe("pwsh");
  expect(launch.args.slice(NONE, THREE)).toStrictEqual(["-NoLogo", "-NoProfile", "-Command"]);
  expect(scriptOf(launch.args)).toContain(
    `& 'pi' --session-dir '${launch.sessionDir}' --tools 'read,bash' 'You are the implementer.'`,
  );
  expect(scriptOf(launch.args)).toContain("exit-code");
  expect(scriptOf(launch.args)).not.toContain("--print");
});

it(
  "hands the run its identity in the environment and keeps the token off the command line",
  { timeout: 10_000 },
  () => {
    expect.hasAssertions();
    const launch = buildTerminalLaunch(specOf(), { env: { PATH: "/bin" }, sessionRoot: "/runs" });
    const shimDir = tkitchenShimDir("/runs");
    expect(launch.env).toStrictEqual({
      PATH: `${shimDir}${pathDelimiter()}/bin`,
      TK_EXECUTOR: "pi",
      TK_PLAN_ID: "plan-launch-0001",
      TK_RUN_TOKEN: "secret-run-token",
      TK_SESSION_DIR: launch.sessionDir,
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

it("inherits the host environment when options.env is omitted", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const launch = buildTerminalLaunch(specOf(), { sessionRoot: "/runs" });
  const pathKeys = Object.keys(launch.env).filter((key) => key.toLowerCase() === "path");
  expect(pathKeys).toHaveLength(ONE);
  expect(launch.env["TK_RUN_TOKEN"]).toBe("secret-run-token");
});

it("prepends the shim dir to a mixed-case Path key without duplicating PATH", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const systemDir = String.raw`C:\Windows\System32`;
  const launch = buildTerminalLaunch(specOf(), { env: { Path: systemDir }, sessionRoot: "/runs" });
  const pathKeys = Object.keys(launch.env).filter((key) => key.toLowerCase() === "path");
  expect(pathKeys).toStrictEqual(["Path"]);
  expect(launch.env["Path"]).toBe(`${tkitchenShimDir("/runs")}${pathDelimiter()}${systemDir}`);
});
