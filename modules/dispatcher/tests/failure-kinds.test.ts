import { expect, it } from "vitest";
import { classifyFailure } from "../index.ts";

it("classifies 401 and not logged in errors as setup", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(classifyFailure("OpenAI API error (401): Incorrect API key provided")).toBe("setup");
  expect(classifyFailure("No API key found for openai. Use /login to log into a provider")).toBe("setup");
  expect(classifyFailure("User is not logged in")).toBe("setup");
});

it("classifies quota and billing errors as setup", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(classifyFailure("You exceeded your current quota, please check your plan and billing details.")).toBe("setup");
  expect(classifyFailure("insufficient_quota: billing account required")).toBe("setup");
});

it("classifies 429 rate limit errors as setup", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(classifyFailure("HTTP 429 Too Many Requests: rate limit exceeded")).toBe("setup");
});

it("classifies unknown model errors as setup", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(classifyFailure('Error: Model "nosuch/model" not found. Use --list-models to see available models.')).toBe(
    "setup",
  );
  expect(classifyFailure('model "nosuch/model" not available or provider not logged in')).toBe("setup");
});

it("classifies missing pi program errors as setup", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  expect(classifyFailure("pi not found")).toBe("setup");
  expect(classifyFailure("spawn pi ENOENT")).toBe("setup");
});

it("classifies a stack trace or empty text as other", { timeout: 10_000 }, () => {
  expect.hasAssertions();
  const stackTrace = [
    "TypeError: Cannot read properties of undefined (reading 'id')",
    "    at runStep (C:/repo/src/runner.ts:42:17)",
    "    at async main (C:/repo/src/index.ts:12:5)",
  ].join("\n");
  expect(classifyFailure(stackTrace)).toBe("other");
  expect(classifyFailure("ENOENT: no such file or directory, open 'C:/repo/missing.json'")).toBe("other");
  expect(classifyFailure(null)).toBe("other");
  expect(classifyFailure("")).toBe("other");
});
