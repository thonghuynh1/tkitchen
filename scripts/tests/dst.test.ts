import { expect, it } from "vitest";
import { parseDstArgs } from "../dst.ts";

it("parses smoke, replay, changed, deep, and help subcommands", { timeout: 5000 }, () => {
  expect.hasAssertions();

  expect(parseDstArgs(["smoke", "sim/cards-hegel.sim.ts", "--seeds=15"])).toStrictEqual({
    files: ["sim/cards-hegel.sim.ts"],
    kind: "smoke",
    seeds: "15",
  });
  expect(parseDstArgs(["replay", "sim/cards-hegel.sim.ts", "--seed=42"])).toStrictEqual({
    files: ["sim/cards-hegel.sim.ts"],
    kind: "replay",
    seed: "42",
  });
  expect(parseDstArgs(["changed", "--base", "origin/main"])).toStrictEqual({
    baseRef: "origin/main",
    kind: "changed",
  });
  expect(
    parseDstArgs([
      "deep",
      "sim/cards-hegel.sim.ts",
      "--seeds=500",
      "--trace=.scratch/trace.jsonl",
      "--json=.scratch/receipt.json",
    ]),
  ).toStrictEqual({
    files: ["sim/cards-hegel.sim.ts"],
    jsonPath: ".scratch/receipt.json",
    kind: "deep",
    seeds: "500",
    tracePath: ".scratch/trace.jsonl",
  });
  expect(parseDstArgs([])).toStrictEqual({ kind: "help" });
});
