import type { AnswerRead, FindingAnswer, PlanDraft, PlanFindingInput, PlanStepDraft } from "../../../plans/index.ts";
import type { Body } from "./tk-context.ts";

const MIN_POSITIVE = 1;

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

function parseFindingInput(raw: unknown): PlanFindingInput | null {
  if (!isRecord(raw)) {
    return null;
  }
  const level = textField(raw, "level");
  const text = nonEmptyText(raw, "text");
  if ((level !== "blocker" && level !== "warning") || text === null) {
    return null;
  }
  return { level, text };
}

function parseFindingInputs(raw: unknown): readonly PlanFindingInput[] | null {
  return parseAll(raw, parseFindingInput);
}

function parseFindingAnswerBody(raw: Body, rev: number, number: number): FindingAnswer | null {
  if (raw["addressed"] === true && !("ignoredReason" in raw)) {
    return { addressed: true, number, rev };
  }
  const ignoredReason = nonEmptyText(raw, "ignoredReason");
  if (ignoredReason !== null && !("addressed" in raw)) {
    return { ignoredReason, number, rev };
  }
  return null;
}

function positiveIntField(raw: Body, key: string): number | null {
  const value = intField(raw, key);
  if (value === null || value < MIN_POSITIVE) {
    return null;
  }
  return value;
}

function parseFindingAnswer(raw: unknown): FindingAnswer | null {
  if (!isRecord(raw)) {
    return null;
  }
  const rev = positiveIntField(raw, "rev");
  const number = positiveIntField(raw, "number");
  if (rev === null || number === null) {
    return null;
  }
  return parseFindingAnswerBody(raw, rev, number);
}

function parseFindingAnswers(raw: unknown): readonly FindingAnswer[] | null {
  return parseAll(raw, parseFindingAnswer);
}

export {
  intField,
  isRecord,
  listField,
  nonEmptyText,
  parseAnswersRead,
  parseDraft,
  parseFindingAnswers,
  parseFindingInputs,
  parseNumbers,
  textField,
};
