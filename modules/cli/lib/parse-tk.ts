import type { ParsedCommand } from "./contract.ts";

type FlagKind = "int" | "list" | "text";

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

const RADIX = 10;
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
    flags: { "--base-rev": { field: "baseRev", kind: "int" }, "--file": { field: "file", kind: "text" } },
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
      "--concerns": { field: "concerns", kind: "text" },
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

function intOf(raw: string): number | null {
  const parsed = Number.parseInt(raw, RADIX);
  if (!Number.isInteger(parsed) || String(parsed) !== raw) {
    return null;
  }
  return parsed;
}

function listOf(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return [];
}

function assign(fields: Fields, flag: FlagSpec, raw: string): Fields | null {
  if (flag.kind === "int") {
    const value = intOf(raw);
    if (value === null) {
      return null;
    }
    return { ...fields, [flag.field]: value };
  }
  if (flag.kind === "list") {
    return { ...fields, [flag.field]: [...listOf(fields[flag.field]), raw] };
  }
  return { ...fields, [flag.field]: raw };
}

interface FlagPair {
  readonly name: string;
  readonly raw: string | null;
}

function flagOf(spec: RouteSpec, name: string): FlagSpec | null {
  return spec.flags[name] ?? CONNECTION_FLAGS[name] ?? null;
}

function applyFlag(spec: RouteSpec, fields: Fields, pair: FlagPair): Fields | string {
  const flag = flagOf(spec, pair.name);
  if (flag === null) {
    return `unknown argument: ${pair.name}`;
  }
  if (pair.raw === null) {
    return `${pair.name} needs a value`;
  }
  return assign(fields, flag, pair.raw) ?? `${pair.name} needs a whole number`;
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

function lacksPlanRev(spec: RouteSpec, fields: Fields): boolean {
  return spec.path === "step/validate" && PLAN_VERDICTS.has(String(fields["verdict"])) && !("rev" in fields);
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
