import { appendItem, assignStructured, intOf } from "./parse-tk-findings.ts";
import type { ParsedCommand } from "./contract.ts";
import type { StructuredFlagKind } from "./parse-tk-findings.ts";

type FlagKind = StructuredFlagKind | "int" | "list" | "text";

interface FlagSpec {
  readonly field: string;
  readonly kind: FlagKind;
}

interface RouteSpec {
  readonly flags: Readonly<Record<string, FlagSpec>>;
  readonly method: "GET" | "POST";
  readonly path: string;
}

type Fields = Readonly<Record<string, unknown>>;

const FLAG_PAIR = 2;
const CONNECTION_FIELDS: readonly string[] = ["planId", "token", "url"];
const PLAN_VERDICTS: ReadonlySet<string> = new Set(["not_ready", "ready"]);

const CONNECTION_FLAGS: Readonly<Record<string, FlagSpec>> = {
  "--plan-id": { field: "planId", kind: "text" },
  "--token": { field: "token", kind: "text" },
  "--url": { field: "url", kind: "text" },
};

const ROUTES: Readonly<Record<string, RouteSpec>> = {
  guide: { flags: {}, method: "GET", path: "guide" },
  "plan checkout": { flags: {}, method: "GET", path: "plan/checkout" },
  "plan load": { flags: {}, method: "GET", path: "plan/load" },
  "plan save": {
    flags: {
      "--addressed": { field: "answers", kind: "addressed" },
      "--base-rev": { field: "baseRev", kind: "int" },
      "--file": { field: "file", kind: "text" },
      "--ignored": { field: "answers", kind: "ignored" },
    },
    method: "POST",
    path: "plan/save",
  },
  "question add": {
    flags: {
      "--assumption": { field: "assumption", kind: "text" },
      "--option": { field: "options", kind: "list" },
      "--recommended": { field: "recommended", kind: "text" },
      "--text": { field: "text", kind: "text" },
    },
    method: "POST",
    path: "question/add",
  },
  "question answer": {
    flags: {
      "--answer": { field: "answer", kind: "text" },
      "--number": { field: "number", kind: "int" },
      "--on-behalf-of": { field: "onBehalfOf", kind: "text" },
    },
    method: "POST",
    path: "question/answer",
  },
  "step update": {
    flags: {
      "--action": { field: "action", kind: "text" },
      "--expected-version": { field: "expectedVersion", kind: "int" },
      "--pr-url": { field: "prUrl", kind: "text" },
      "--step-key": { field: "stepKey", kind: "text" },
    },
    method: "POST",
    path: "step/update",
  },
  "step validate": {
    flags: {
      "--finding": { field: "findings", kind: "finding" },
      "--rev": { field: "rev", kind: "int" },
      "--step-key": { field: "stepKey", kind: "text" },
      "--verdict": { field: "verdict", kind: "text" },
    },
    method: "POST",
    path: "step/validate",
  },
  "work finish": {
    flags: {
      "--concern": { field: "concern", kind: "text" },
      "--session-file": { field: "sessionFile", kind: "text" },
    },
    method: "POST",
    path: "work/finish",
  },
  "work start": { flags: {}, method: "POST", path: "work/start" },
};

function refused(complaint: string): ParsedCommand {
  return { complaint, ok: false, showUsage: false };
}

function assign(fields: Fields, flag: FlagSpec, raw: string): Fields | string {
  if (flag.kind === "int") {
    const value = intOf(raw);
    if (value === null) {
      return "needs a whole number";
    }
    return { ...fields, [flag.field]: value };
  }
  if (flag.kind === "list") {
    return appendItem(fields, flag.field, raw);
  }
  if (flag.kind === "text") {
    return { ...fields, [flag.field]: raw };
  }
  return assignStructured(fields, { field: flag.field, kind: flag.kind }, raw);
}

interface FlagPair {
  readonly name: string;
  readonly raw: string | null;
}

function flagOf(spec: RouteSpec, name: string): FlagSpec | null {
  return spec.flags[name] ?? CONNECTION_FLAGS[name] ?? null;
}

function flagError(name: string, error: string): string {
  if (error === "needs a whole number") {
    return `${name} ${error}`;
  }
  return error;
}

function applyFlag(spec: RouteSpec, fields: Fields, pair: FlagPair): Fields | string {
  const flag = flagOf(spec, pair.name);
  if (flag === null) {
    return `unknown argument: ${pair.name}`;
  }
  if (pair.raw === null) {
    return `${pair.name} needs a value`;
  }
  const assigned = assign(fields, flag, pair.raw);
  if (typeof assigned === "string") {
    return flagError(pair.name, assigned);
  }
  return assigned;
}

function collect(spec: RouteSpec, words: readonly string[]): Fields | string {
  let fields: Fields = {};
  for (let index = 0; index < words.length; index += FLAG_PAIR) {
    const [name = "", raw = null] = words.slice(index, index + FLAG_PAIR);
    const next = applyFlag(spec, fields, { name, raw });
    if (typeof next === "string") {
      return next;
    }
    fields = next;
  }
  return fields;
}

const SINGLE_WORD = 1;

function specOf(words: readonly string[]): { readonly flagStart: number; readonly spec: RouteSpec } | null {
  const [group = "", verb = ""] = words;
  const single = ROUTES[group];
  if (single) {
    return { flagStart: SINGLE_WORD, spec: single };
  }
  const pair = ROUTES[`${group} ${verb}`];
  if (pair) {
    return { flagStart: FLAG_PAIR, spec: pair };
  }
  return null;
}

function needsPlanRev(fields: Fields): boolean {
  return "findings" in fields || PLAN_VERDICTS.has(String(fields["verdict"])) || !("verdict" in fields);
}

function lacksPlanRev(spec: RouteSpec, fields: Fields): boolean {
  if (spec.path !== "step/validate" || "rev" in fields || "stepKey" in fields) {
    return false;
  }
  return needsPlanRev(fields);
}

function parseTk(words: readonly string[]): ParsedCommand {
  const matched = specOf(words);
  if (matched === null) {
    return { complaint: `unknown command: ${words.join(" ")}`, ok: false, showUsage: true };
  }
  const { flagStart, spec } = matched;
  const fields = collect(spec, words.slice(flagStart));
  if (typeof fields === "string") {
    return refused(fields);
  }
  if (lacksPlanRev(spec, fields)) {
    return refused("a plan verdict needs --rev <the revision you read>");
  }
  return { command: { kind: "tk", request: { fields, method: spec.method, path: spec.path } }, ok: true };
}

export { CONNECTION_FIELDS, parseTk };
