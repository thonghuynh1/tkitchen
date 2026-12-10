import type { IncomingMessage, ServerResponse } from "node:http";
import type { RunAuthOutcome, RunId } from "../../../plans/index.ts";
import { bearerToken, readRawBytes, sendJson } from "./tk-http.ts";
import { PLAN_LOOP } from "../../../plans/index.ts";
import type { TkPath } from "./tk-http.ts";
import type { TkServerOptions } from "../contract.ts";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";

const gunzipAsync = promisify(gunzip);

const SESSION_UPLOAD_ROUTE = "work/session";
const STATUS_OK = 200;
const STATUS_BAD_REQUEST = 400;
const STATUS_UNAUTHORIZED = 401;
const STATUS_FORBIDDEN = 403;
const STATUS_METHOD_NOT_ALLOWED = 405;
const STATUS_CONFLICT = 409;
const STATUS_PAYLOAD_TOO_LARGE = 413;
const EMPTY_LENGTH = 0;
const ZERO = 0;
const NON_NEGATIVE_INT = /^\d+$/u;

interface SessionHeaders {
  readonly contextTokens: number;
  readonly executor: string;
  readonly model: string;
  readonly sessionKey: string;
}

interface UploadCall {
  readonly options: TkServerOptions;
  readonly path: TkPath;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
}

function headerText(req: IncomingMessage, name: string): string | null {
  const raw = req.headers[name];
  if (typeof raw !== "string") {
    return null;
  }
  return raw.trim();
}

function requiredHeader(req: IncomingMessage, name: string): string | null {
  const text = headerText(req, name);
  if (text === null || text === "") {
    return null;
  }
  return text;
}

function parseContextTokens(raw: string | null): number | null {
  if (raw === null || !NON_NEGATIVE_INT.test(raw)) {
    return null;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < ZERO) {
    return null;
  }
  return parsed;
}

function parseSessionHeaders(req: IncomingMessage): SessionHeaders | string {
  const sessionKey = requiredHeader(req, "x-session-id");
  const executor = requiredHeader(req, "x-executor");
  const model = headerText(req, "x-model");
  const contextTokens = parseContextTokens(headerText(req, "x-context-tokens"));
  if (sessionKey === null || executor === null || model === null || contextTokens === null) {
    return "missing or invalid session upload headers";
  }
  return { contextTokens, executor, model, sessionKey };
}

async function isValidGzip(bytes: Buffer): Promise<boolean> {
  if (bytes.length === EMPTY_LENGTH) {
    return false;
  }
  try {
    await gunzipAsync(bytes);
    return true;
  } catch {
    return false;
  }
}

function sendError(res: ServerResponse, status: number, error: string): void {
  sendJson(res, status, { error, ok: false });
}

function authErrorStatus(auth: RunAuthOutcome): { readonly error: string; readonly status: number } | null {
  if (auth.kind === "unauthorized") {
    return { error: "unauthorized", status: STATUS_UNAUTHORIZED };
  }
  if (auth.kind === "forbidden") {
    return { error: "forbidden", status: STATUS_FORBIDDEN };
  }
  return null;
}

function extractUploadToken(call: UploadCall): string | null {
  if (call.req.method !== "POST") {
    sendError(call.res, STATUS_METHOD_NOT_ALLOWED, "method not allowed");
    return null;
  }
  const token = bearerToken(call.req);
  if (token === null) {
    sendError(call.res, STATUS_UNAUTHORIZED, "unauthorized");
    return null;
  }
  return token;
}

function verifiedRunId(call: UploadCall, token: string): RunId | null {
  const auth = call.options.store.authenticateRunToken({ planId: call.path.planId, token });
  const denied = authErrorStatus(auth);
  if (denied !== null) {
    sendError(call.res, denied.status, denied.error);
    return null;
  }
  if (auth.kind !== "ok") {
    return null;
  }
  return auth.run.id;
}

function authenticateUpload(call: UploadCall): RunId | null {
  const token = extractUploadToken(call);
  if (token === null) {
    return null;
  }
  return verifiedRunId(call, token);
}

interface PersistUploadInput {
  readonly bytes: Buffer;
  readonly call: UploadCall;
  readonly headers: SessionHeaders;
  readonly runId: RunId;
}

function persistUpload(input: PersistUploadInput): void {
  const { bytes, call, headers, runId } = input;
  const stored = call.options.store.storeRunSession({
    contextTokens: headers.contextTokens,
    executor: headers.executor,
    model: headers.model,
    raw: bytes,
    runId,
    sessionKey: headers.sessionKey,
  });
  if (!stored) {
    sendError(call.res, STATUS_CONFLICT, "run already ended");
    return;
  }
  sendJson(call.res, STATUS_OK, { ok: true, runId, sessionId: headers.sessionKey });
}

async function storeValidatedUpload(call: UploadCall, runId: RunId, bytes: Buffer): Promise<void> {
  const headers = parseSessionHeaders(call.req);
  if (typeof headers === "string") {
    sendError(call.res, STATUS_BAD_REQUEST, headers);
    return;
  }
  if (!(await isValidGzip(bytes))) {
    sendError(call.res, STATUS_BAD_REQUEST, "malformed gzip");
    return;
  }
  persistUpload({ bytes, call, headers, runId });
}

async function processSessionUpload(call: UploadCall): Promise<void> {
  const raw = await readRawBytes(call.req, PLAN_LOOP.uploadCapBytes);
  const runId = authenticateUpload(call);
  if (runId === null) {
    return;
  }
  if (raw.kind === "too-large") {
    sendError(call.res, STATUS_PAYLOAD_TOO_LARGE, "session upload too large");
    return;
  }
  await storeValidatedUpload(call, runId, raw.bytes);
}

export { SESSION_UPLOAD_ROUTE, processSessionUpload };
