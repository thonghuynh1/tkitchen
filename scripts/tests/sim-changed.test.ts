import {
  DEFAULT_SIM_CHANGED_CONFIG,
  planSimRun,
  readSimChangedStamp,
  readSimStamp,
  writeSimChangedStamp,
  writeSimStamp,
} from "../sim-changed.ts";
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

it("ignores deleted or renamed non-code, scratch, and docs files without escalating", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const plan = planSimRun(
    [
      { path: ".scratch/kitchen-modules/overview.md", status: "D" },
      { path: ".scratch/kitchen-modules/probe.ts", status: "D" },
      { path: "docs/old.md", status: "R100" },
    ],
    DEFAULT_SIM_CHANGED_CONFIG,
  );
  expect(plan).toStrictEqual({
    ignored: [".scratch/kitchen-modules/overview.md", ".scratch/kitchen-modules/probe.ts", "docs/old.md"],
    kind: "none",
  });
});

it("roundtrips the sim pass SHA stamps in a temporary directory", { timeout: 1000 }, () => {
  expect.hasAssertions();

  const dir = mkdtempSync(path.join(tmpdir(), "sim-stamp-"));
  const sha = "0123456789abcdef0123456789abcdef01234567";
  try {
    expect([readSimStamp(dir), readSimChangedStamp(dir)]).toStrictEqual([null, null]);
    writeSimStamp(dir, sha);
    writeSimChangedStamp(dir, sha);
    expect([readSimStamp(dir), readSimChangedStamp(dir)]).toStrictEqual([sha, sha]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
