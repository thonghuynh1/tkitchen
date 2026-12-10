import type { Body, TkReply } from "./tk-context.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PlanId } from "../../../plans/index.ts";
import { isPlanId } from "../../../plans/index.ts";
import { isRecord } from "./tk-body.ts";
import { once } from "node:events";

const MAX_BODY_BYTES = 1_048_576;
const STATUS_BAD_REQUEST = 400;
const STATUS_PAYLOAD_TOO_LARGE = 413;
const TK_PREFIX = "/v1/tk/plans/";
const BEARER_PREFIX = "Bearer ";
const MIN_ROUTE_PARTS = 1;
const MAX_ROUTE_PARTS = 2;

type RawBytes = { readonly bytes: Buffer; readonly kind: "ok" } | { readonly kind: "too-large" };

type RawBody = { readonly kind: "ok"; readonly text: string } | { readonly kind: "too-large" };

type BodyOutcome = { readonly body: Body; readonly kind: "ok" } | { readonly kind: "refused"; readonly reply: TkReply };

type JsonOutcome = { readonly kind: "invalid" } | { readonly kind: "json"; readonly value: unknown };

interface TkPath {
  readonly planId: PlanId;
  readonly route: string;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function validRoute(route: readonly string[]): boolean {
  return route.length >= MIN_ROUTE_PARTS && route.length <= MAX_ROUTE_PARTS && route.every((part) => part !== "");
}

function pathOf(pathname: string): TkPath | null {
  if (!pathname.startsWith(TK_PREFIX)) {
    return null;
  }
  const [planId = "", ...route] = pathname.slice(TK_PREFIX.length).split("/");
  if (!isPlanId(planId) || !validRoute(route)) {
    return null;
  }
  return { planId, route: route.join("/") };
}

function bearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return null;
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  if (token === "") {
    return null;
  }
  return token;
}

async function readRawBytes(req: IncomingMessage, maxBytes: number): Promise<RawBytes> {
  const chunks: Buffer[] = [];
  let total = 0;
  req.on("data", (chunk: Buffer) => {
    total += chunk.length;
    if (total <= maxBytes) {
      chunks.push(chunk);
    }
  });
  await once(req, "end");
  if (total > maxBytes) {
    return { kind: "too-large" };
  }
  return { bytes: Buffer.concat(chunks), kind: "ok" };
}

async function readRawBody(req: IncomingMessage, maxBytes: number = MAX_BODY_BYTES): Promise<RawBody> {
  const raw = await readRawBytes(req, maxBytes);
  if (raw.kind === "too-large") {
    return raw;
  }
  return { kind: "ok", text: raw.bytes.toString("utf8") };
}

function refusedBody(status: number, error: string): BodyOutcome {
  return { kind: "refused", reply: { body: { error, ok: false }, status, wrote: false } };
}

function parseJson(text: string): JsonOutcome {
  try {
    return { kind: "json", value: JSON.parse(text) };
  } catch {
    return { kind: "invalid" };
  }
}

function parseBody(raw: RawBody): BodyOutcome {
  if (raw.kind === "too-large") {
    return refusedBody(STATUS_PAYLOAD_TOO_LARGE, "request body too large");
  }
  if (raw.text.trim() === "") {
    return { body: {}, kind: "ok" };
  }
  const parsed = parseJson(raw.text);
  if (parsed.kind === "invalid") {
    return refusedBody(STATUS_BAD_REQUEST, "invalid json");
  }
  if (!isRecord(parsed.value)) {
    return refusedBody(STATUS_BAD_REQUEST, "json body must be an object");
  }
  return { body: parsed.value, kind: "ok" };
}

export { bearerToken, parseBody, pathOf, readRawBody, readRawBytes, sendJson };
export type { BodyOutcome, TkPath };
