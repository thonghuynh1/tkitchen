import type { AnswerRead, PlanDraft, PlanStepDraft } from "../../../plans/index.ts";
import type { Body } from "./tk-context.ts";

interface StepLists {
  readonly dependsOn: readonly string[];
  readonly substeps: readonly string[];
}

function isRecord(value: unknown): value is Body {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function textField(body: Body, key: string): string | null {
  const value = body[key];
  if (typeof value === "string") {
    return value;
  }
  return null;
}

function nonEmptyText(body: Body, key: string): string | null {
  const value = textField(body, key);
  if (value === null || value.trim() === "") {
    return null;
  }
  return value;
}

function intField(body: Body, key: string): number | null {
  const value = body[key];
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }
  return null;
}

function listField(body: Body, key: string): readonly string[] | null {
  const value = body[key];
  if (isStringList(value)) {
    return value;
  }
  return null;
}

function parseLists(raw: Body): StepLists | null {
  const dependsOn = listField(raw, "dependsOn");
  const substeps = listField(raw, "substeps");
  if (dependsOn === null || substeps === null) {
    return null;
  }
  return { dependsOn, substeps };
}

function parseStep(raw: unknown): PlanStepDraft | null {
  if (!isRecord(raw)) {
    return null;
  }
  const key = nonEmptyText(raw, "key");
  const title = nonEmptyText(raw, "title");
  const lists = parseLists(raw);
  if (key === null || title === null || lists === null) {
    return null;
  }
  return { ...lists, key, repo: textField(raw, "repo"), title };
}

function parseAll<Item>(raw: unknown, parseOne: (item: unknown) => Item | null): readonly Item[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const valid: Item[] = [];
  for (const entry of raw) {
    const item = parseOne(entry);
    if (item === null) {
      return null;
    }
    valid.push(item);
  }
  return valid;
}

function parseDraft(raw: unknown): PlanDraft | null {
  if (!isRecord(raw)) {
    return null;
  }
  const body = textField(raw, "body");
  const steps = parseAll(raw["steps"], parseStep);
  if (body === null || steps === null) {
    return null;
  }
  return { body, steps };
}

function parseNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return raw;
  }
  return null;
}

function parseNumbers(raw: unknown): readonly number[] | null {
  return parseAll(raw, parseNumber);
}

function parseAnswerRead(raw: unknown): AnswerRead | null {
  if (!isRecord(raw)) {
    return null;
  }
  const number = intField(raw, "number");
  const answer = textField(raw, "answer");
  if (number === null || answer === null) {
    return null;
  }
  return { answer, number };
}

function parseAnswersRead(raw: unknown): readonly AnswerRead[] | null {
  return parseAll(raw, parseAnswerRead);
}

export { intField, isRecord, listField, nonEmptyText, parseAnswersRead, parseDraft, parseNumbers, textField };
