import { expect, it } from "vitest";
import type { CapabilityObservation } from "../index.ts";
import { verifyAdapterConformance } from "../index.ts";

const OBSERVATIONS: readonly CapabilityObservation[] = [
  { capability: "spawn", status: "pass" },
  { capability: "attach", status: "fail" },
  { capability: "stop", status: "pass" },
];

it("passes when every failure matches a declared diff and flags undocumented or stale diffs", { timeout: 5000 }, () => {
  expect.hasAssertions();

  const clean = verifyAdapterConformance({
    adapter: "keeper",
    declaredDiffs: { attach: "headless keeper does not support interactive attach" },
    observations: OBSERVATIONS,
  });
  const undocumented = verifyAdapterConformance({
    adapter: "keeper",
    declaredDiffs: {},
    observations: OBSERVATIONS,
  });
  const stale = verifyAdapterConformance({
    adapter: "keeper",
    declaredDiffs: {
      attach: "headless keeper does not support interactive attach",
      ghost: "removed capability",
      stop: "fixed last sprint",
    },
    observations: OBSERVATIONS,
  });
  expect(clean).toStrictEqual([]);
  expect(undocumented.map((item) => item.kind)).toStrictEqual(["UNDOCUMENTED_DIFF"]);
  expect(stale.map((item) => `${item.kind}:${item.capability}`)).toStrictEqual(["STALE_DIFF:stop", "STALE_DIFF:ghost"]);
});
