import type { BehavioralControl, CommandExecution } from "../altered.ts";
import {
  countOccurrences,
  discoverControls,
  evaluateControlOutcome,
  filterChangedControls,
  runAlteredSuite,
  selectControls,
} from "../altered.ts";
import { expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { removeTempDir } from "../temp-dir.ts";
import { tmpdir } from "node:os";

const ZERO = 0;
const ONE = 1;
const TWO = 2;
const TEN = 10;

const sampleControl: BehavioralControl = {
  command: ["check", "rule"],
  expectFailure: "expected_code",
  file: "app/modules/sample/lib/sample.ts",
  name: "sample/break-rule",
  next: "const ok = false;",
  old: "const ok = true;",
};

function runSampleCheck(cwd: string): CommandExecution {
  const text = readFileSync(path.join(cwd, "app", "modules", "sample", "lib", "sample.ts"), "utf8");
  if (text.includes("const ok = true;")) {
    return { exitCode: ZERO, output: "baseline ok" };
  }
  return { exitCode: ONE, output: "failed: expected_code" };
}

function createSampleRepo(): { readonly dir: string; readonly file: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "altered-src-"));
  const libDir = path.join(dir, "app", "modules", "sample", "lib");
  mkdirSync(libDir, { recursive: true });
  const file = path.join(libDir, "sample.ts");
  writeFileSync(file, "const ok = true;\n", "utf8");
  return { dir, file };
}

it("counts substring occurrences and rejects empty needles", { timeout: 5000 }, () => {
  expect.hasAssertions();

  expect(countOccurrences("a b a", "a")).toBe(TWO);
  expect(countOccurrences("a b a", "z")).toBe(ZERO);
  expect(countOccurrences("a b a", "")).toBe(ZERO);
});

it("classifies caught, escaped, wrong_failure, and array-expected negative controls", { timeout: 5000 }, () => {
  expect.hasAssertions();

  expect(evaluateControlOutcome(sampleControl, { exitCode: ONE, output: "failed: expected_code" }, TEN)).toMatchObject({
    ok: true,
    status: "caught",
  });
  expect(evaluateControlOutcome(sampleControl, { exitCode: ZERO, output: "all green" }, TEN)).toMatchObject({
    ok: false,
    status: "escaped",
  });
  expect(evaluateControlOutcome(sampleControl, { exitCode: ONE, output: "SyntaxError" }, TEN)).toMatchObject({
    ok: false,
    status: "wrong_failure",
  });

  const multi: BehavioralControl = { ...sampleControl, expectFailure: ["alpha", "beta"] };
  expect(evaluateControlOutcome(multi, { exitCode: ONE, output: "Error: beta fired" }, TEN)).toMatchObject({
    ok: true,
    status: "caught",
  });
});

it("classifies passing and failing positive controls", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const positive: BehavioralControl = { ...sampleControl, expectFailure: null, name: "sample/positive" };
  expect(evaluateControlOutcome(positive, { exitCode: ZERO, output: "ok" }, TEN)).toMatchObject({
    ok: true,
    status: "passed_positive",
  });
  expect(evaluateControlOutcome(positive, { exitCode: ONE, output: "boom" }, TEN)).toMatchObject({
    ok: false,
    status: "unexpected_failure",
  });
});

it("selects by module prefix or exact name and filters changed modules", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const other: BehavioralControl = {
    ...sampleControl,
    file: "app/modules/other/lib/other.ts",
    name: "other/rule",
  };

  expect(selectControls([sampleControl, other], ["sample"])).toStrictEqual([sampleControl]);
  expect(filterChangedControls([sampleControl, other], ["app/modules/other/lib/helper.ts"])).toStrictEqual([other]);
  expect(() => selectControls([sampleControl], ["unknown"])).toThrow("Unknown altered control or module: unknown");
});

it("discovers per-module altered control files across the repo", { timeout: 5000 }, async () => {
  expect.hasAssertions();

  const discovered = await discoverControls(process.cwd());
  const names = discovered.map((control) => control.name);

  expect(names).toContain("cards/allow-non-owner-create");
  expect(names).toContain("cards/skip-title-trim");
});

it(
  "mutates only the isolated temp copy, verifies baseline first, and catches stale anchors",
  { timeout: 5000 },
  async () => {
    expect.hasAssertions();

    const { dir, file } = createSampleRepo();
    try {
      const stale: BehavioralControl = { ...sampleControl, name: "sample/stale", old: "const missing = 1;" };
      const [first, second] = await runAlteredSuite(dir, [], {
        controls: [sampleControl, stale],
        copyEntries: ["app"],
        runner: runSampleCheck,
      });

      expect(first).toMatchObject({ ok: true, status: "caught" });
      expect(second).toMatchObject({ ok: false, status: "anchor_error" });
      expect(readFileSync(file, "utf8")).toBe("const ok = true;\n");
    } finally {
      removeTempDir(dir);
    }
  },
);
