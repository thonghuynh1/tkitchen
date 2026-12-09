import { DEFAULT_SIM_CHANGED_CONFIG, planSimRun, readSimStamp, writeSimStamp } from "../sim-changed.ts";
import { expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

it("skips sim when only non-code files changed", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const plan = planSimRun(
    [
      { path: "README.md", status: "M" },
      { path: "docs/MODULES.md", status: "A" },
    ],
    DEFAULT_SIM_CHANGED_CONFIG,
  );
  expect(plan).toStrictEqual({
    ignored: ["README.md", "docs/MODULES.md"],
    kind: "none",
  });
});

it("runs related sim tests when a source file changed", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const plan = planSimRun(
    [
      { path: "modules/board/lib/store.ts", status: "M" },
      { path: "README.md", status: "M" },
    ],
    DEFAULT_SIM_CHANGED_CONFIG,
  );
  expect(plan).toStrictEqual({
    files: ["modules/board/lib/store.ts"],
    ignored: ["README.md"],
    kind: "related",
  });
});

it("escalates to a full sim run when a file is deleted or renamed", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const deletedPlan = planSimRun([{ path: "modules/board/lib/old.ts", status: "D" }], DEFAULT_SIM_CHANGED_CONFIG);
  expect(deletedPlan).toStrictEqual({
    ignored: [],
    kind: "full",
    reasons: ["deleted:modules/board/lib/old.ts"],
  });

  const renamedPlan = planSimRun([{ path: "modules/board/lib/new.ts", status: "R100" }], DEFAULT_SIM_CHANGED_CONFIG);
  expect(renamedPlan).toStrictEqual({
    ignored: [],
    kind: "full",
    reasons: ["renamed:modules/board/lib/new.ts"],
  });
});

it("escalates to a full sim run for escalation files and prefixes", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const configPlan = planSimRun([{ path: "vitest.sim.config.ts", status: "M" }], DEFAULT_SIM_CHANGED_CONFIG);
  expect(configPlan).toStrictEqual({
    ignored: [],
    kind: "full",
    reasons: ["config:vitest.sim.config.ts"],
  });

  const prefixPlan = planSimRun([{ path: "sim/world/world.ts", status: "M" }], DEFAULT_SIM_CHANGED_CONFIG);
  expect(prefixPlan).toStrictEqual({
    ignored: [],
    kind: "full",
    reasons: ["prefix:sim/world/world.ts"],
  });
});

it("roundtrips the sim pass SHA stamp in a temporary directory", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const dir = mkdtempSync(path.join(tmpdir(), "sim-stamp-"));
  try {
    expect(readSimStamp(dir)).toBeNull();
    const sha = "0123456789abcdef0123456789abcdef01234567";
    writeSimStamp(dir, sha);
    expect(readSimStamp(dir)).toBe(sha);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
