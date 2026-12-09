import { expect, it } from "vitest";
import { parseCommand } from "../index.ts";

const BASE_REV = 3;
const URL_FLAG = "https://x.test/1";

it("parses a tk verb with its flags into a request", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(parseCommand(["step", "update", "--action", "submit_for_review", "--pr-url", URL_FLAG])).toStrictEqual({
    command: {
      kind: "tk",
      request: { fields: { action: "submit_for_review", prUrl: URL_FLAG }, method: "POST", path: "step/update" },
    },
    ok: true,
  });
});

it("collects repeated --option flags and whole-number flags", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const question = parseCommand(["question", "add", "--text", "Q", "--option", "a", "--option", "b"]);
  expect(question).toMatchObject({ command: { request: { fields: { options: ["a", "b"], text: "Q" } } }, ok: true });
  expect(parseCommand(["plan", "save", "--base-rev", String(BASE_REV)])).toMatchObject({
    command: { request: { fields: { baseRev: BASE_REV }, path: "plan/save" } },
    ok: true,
  });
});

it("refuses an unknown verb, flag, number or missing value", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(parseCommand(["plan", "nothing"])).toMatchObject({ ok: false, showUsage: true });
  expect(parseCommand(["work", "start", "--nope", "1"])).toMatchObject({
    complaint: "unknown argument: --nope",
    ok: false,
  });
  expect(parseCommand(["plan", "save", "--base-rev", "x"])).toMatchObject({ ok: false });
  expect(parseCommand(["plan", "load", "--plan-id"])).toMatchObject({
    complaint: "--plan-id needs a value",
    ok: false,
  });
});

it("refuses a plan verdict without --rev and lets a review verdict go without one", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  for (const verdict of ["ready", "not_ready"]) {
    expect(parseCommand(["step", "validate", "--verdict", verdict])).toMatchObject({ ok: false, showUsage: false });
    expect(parseCommand(["step", "validate", "--verdict", verdict, "--rev", "2"])).toMatchObject({ ok: true });
  }
  expect(parseCommand(["step", "validate", "--verdict", "approve"])).toMatchObject({ ok: true });
});
