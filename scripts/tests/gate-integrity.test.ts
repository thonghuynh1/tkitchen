import { checkGateIntegrity, inspectVirtualRepo, selfTestGateIntegrity } from "../gate-integrity.ts";
import { expect, it } from "vitest";
import type { BehavioralControl } from "../altered-eval.ts";
import type { VirtualFile } from "../gate-integrity.ts";

const sampleTest: VirtualFile = {
  content: 'it("checks behavior", () => { expect(true).toBe(true); });',
  relPath: "modules/demo/tests/demo.test.ts",
};

const sampleControl: BehavioralControl = {
  command: ["node", "vitest", "run", "modules/demo/tests/demo.test.ts"],
  expectFailure: "checks behavior",
  file: "modules/demo/lib/demo.ts",
  name: "demo/rule",
  next: "b",
  old: "a",
};

it("accepts valid tests, contract suites, and altered controls", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const contractFiles: readonly VirtualFile[] = [
    { content: 'import { run } from "./x.contract.ts"; run();', relPath: "modules/x/tests/x.test.ts" },
    { content: 'it("x", () => { expect(1).toBe(1); });', relPath: "modules/x/tests/x.contract.ts" },
  ];
  expect(inspectVirtualRepo([sampleTest], [sampleControl])).toStrictEqual([]);
  expect(inspectVirtualRepo(contractFiles, [])).toStrictEqual([]);
});

it(
  "catches orphan, hollow, silent-skip, dead-command, unwired-config, and unguarded-sim violations",
  { timeout: 5000 },
  () => {
    expect.hasAssertions();

    const orphan = inspectVirtualRepo(
      [{ content: sampleTest.content, relPath: "modules/demo/tests/orphan.spec.ts" }],
      [],
    );
    const hollow = inspectVirtualRepo([{ content: "export const value = 1;", relPath: sampleTest.relPath }], []);
    const skipped = inspectVirtualRepo(
      [{ content: 'it.skip("x", () => { expect(1).toBe(1); });', relPath: sampleTest.relPath }],
      [],
    );
    const extra = inspectVirtualRepo(
      [{ content: sampleTest.content, relPath: "modules/demo/tests/demo.sim.ts" }],
      [{ ...sampleControl, command: ["vitest", "modules/demo/tests/ghost.test.ts"] }],
      { gateScriptTexts: ["vitest.config.ts"], vitestConfigs: ["vitest.extra.config.ts"] },
    );
    expect([...orphan, ...hollow, ...skipped].map((item) => item.kind)).toStrictEqual([
      "ORPHAN_TEST_FILE",
      "HOLLOW_TEST_FILE",
      "SILENT_SKIP_TEST",
    ]);
    expect(extra.map((item) => item.kind)).toStrictEqual([
      "ORPHAN_TEST_FILE",
      "DEAD_ALTERED_TARGET",
      "UNWIRED_VITEST_CONFIG",
      "SIM_WITHOUT_ALTERED",
    ]);
  },
);

it("passes its built-in self-test and finds zero violations in the live repository", { timeout: 5000 }, async () => {
  expect.hasAssertions();

  expect(() => {
    selfTestGateIntegrity();
  }).not.toThrow();
  await expect(checkGateIntegrity(process.cwd())).resolves.toStrictEqual([]);
});
