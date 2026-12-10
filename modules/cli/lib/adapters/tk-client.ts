import { CONNECTION_FIELDS } from "../parse-tk.ts";
import { ProcessCrash } from "../../../platform/index.ts";
import type { TkRequest } from "../contract.ts";
import { readFile } from "node:fs/promises";

interface TkIo {
  readonly env: (name: string) => string | undefined;
  readonly print: (text: string) => Promise<void>;
}

interface Connection {
  readonly plan: string;
  readonly token: string;
  readonly url: string;
}

type Fields = Readonly<Record<string, unknown>>;

const EXIT_OK = 0;
const EXIT_FAILED = 1;

function textOf(fields: Fields, key: string, fallback: string | undefined): string | null {
  const flagged = fields[key];
  if (typeof flagged === "string" && flagged !== "") {
    return flagged;
  }
  return fallback ?? null;
}

function connectionOf(request: TkRequest, io: TkIo): Connection | string {
  const url = textOf(request.fields, "url", io.env("TK_URL"));
  const token = textOf(request.fields, "token", io.env("TK_RUN_TOKEN"));
  const planId = textOf(request.fields, "planId", io.env("TK_PLAN_ID"));
  if (url === null || token === null || planId === null) {
    return "TK_URL, TK_RUN_TOKEN and TK_PLAN_ID (or --url, --token, --plan-id) are required";
  }
  return { plan: planId, token, url };
}

function bodyFields(fields: Fields): Fields {
  const kept = Object.keys(fields).filter((key) => key !== "file" && !CONNECTION_FIELDS.includes(key));
  return Object.fromEntries(kept.map((key) => [key, fields[key]]));
}

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function listOrEmpty(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) {
    return value;
  }
  return [];
}

function mergedAnswers(draftAnswers: unknown, flagAnswers: unknown): readonly unknown[] | null {
  const combined = [...listOrEmpty(draftAnswers), ...listOrEmpty(flagAnswers)];
  if (combined.length === EXIT_OK) {
    return null;
  }
  return combined;
}

function buildSavedPayload(draft: Fields, fields: Fields): Fields {
  const { answers: draftAnswers, answersRead, incorporates, ...plan } = draft;
  const base = bodyFields(fields);
  const answers = mergedAnswers(draftAnswers, base["answers"]);
  if (answers === null) {
    return { ...base, answersRead, draft: plan, incorporates };
  }
  return { ...base, answers, answersRead, draft: plan, incorporates };
}

async function savedPlanBody(fields: Fields): Promise<Fields | string> {
  const path = fields["file"];
  if (typeof path !== "string") {
    return "plan save needs --file <path> with the plan draft as JSON";
  }
  const draft: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(draft)) {
    return "the plan draft file must hold a JSON object";
  }
  return buildSavedPayload(draft, fields);
}

async function bodyOf(request: TkRequest): Promise<Fields | string> {
  if (request.path === "plan/save") {
    return savedPlanBody(request.fields);
  }
  return bodyFields(request.fields);
}

function failureText(error: string): string {
  return JSON.stringify({ error, ok: false });
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "request failed";
}

async function send(request: TkRequest, connection: Connection, body: Fields): Promise<Response> {
  const route = `${connection.url}/v1/tk/plans/${connection.plan}/${request.path}`;
  const headers = { authorization: `Bearer ${connection.token}`, "content-type": "application/json" };
  if (request.method === "GET") {
    return fetch(route, { headers, method: "GET" });
  }
  return fetch(route, { body: JSON.stringify(body), headers, method: "POST" });
}

function guideOutput(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && typeof parsed["guide"] === "string") {
      return parsed["guide"].trimEnd();
    }
  } catch {
    return null;
  }
  return null;
}

function outputText(request: TkRequest, response: Response, text: string): string {
  if (request.path === "guide" && response.ok) {
    return guideOutput(text) ?? text.trim();
  }
  return text.trim();
}

async function exchange(request: TkRequest, connection: Connection, io: TkIo): Promise<number> {
  const body = await bodyOf(request);
  if (typeof body === "string") {
    await io.print(failureText(body));
    return EXIT_FAILED;
  }
  const response = await send(request, connection, body);
  const text = await response.text();
  await io.print(outputText(request, response, text));
  if (response.ok) {
    return EXIT_OK;
  }
  return EXIT_FAILED;
}

async function runTk(request: TkRequest, io: TkIo): Promise<number> {
  const connection = connectionOf(request, io);
  if (typeof connection === "string") {
    await io.print(failureText(connection));
    return EXIT_FAILED;
  }
  try {
    return await exchange(request, connection, io);
  } catch (error) {
    if (error instanceof ProcessCrash) {
      throw error;
    }
    await io.print(failureText(errorText(error)));
    return EXIT_FAILED;
  }
}

export { runTk };
