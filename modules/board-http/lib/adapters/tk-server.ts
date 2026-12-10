import type { BodyOutcome, TkPath } from "./tk-http.ts";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { PlanId, RunAuthOutcome, RunTokenInput } from "../../../plans/index.ts";
import { SESSION_UPLOAD_ROUTE, processSessionUpload } from "./tk-session-upload.ts";
import type { TkServer, TkServerOptions } from "../contract.ts";
import { bearerToken, parseBody, pathOf, readRawBody, sendJson } from "./tk-http.ts";
import { ProcessCrash } from "../../../platform/index.ts";
import { TK_ROUTES } from "./tk-routes.ts";
import type { TkReply } from "./tk-context.ts";
import type { TkRoute } from "./tk-routes.ts";
import { createServer } from "node:http";
import { failure } from "./tk-context.ts";
import { once } from "node:events";
import { textField } from "./tk-body.ts";

const LOOPBACK_HOST = "127.0.0.1";
const ANY_PORT = 0;
const STATUS_UNAUTHORIZED = 401;
const STATUS_FORBIDDEN = 403;
const STATUS_NOT_FOUND = 404;
const STATUS_METHOD_NOT_ALLOWED = 405;
const STATUS_INTERNAL = 500;

interface TkFound {
  readonly path: TkPath;
  readonly route: TkRoute;
}

interface TkAdmitted {
  readonly found: TkFound;
  readonly token: string;
}

interface TkDelivery {
  readonly planId: PlanId;
  readonly reply: TkReply;
}

interface TkCall {
  readonly body: BodyOutcome;
  readonly path: TkPath;
  readonly route: TkRoute;
  readonly token: string;
}

function scopeOf(call: TkCall): RunTokenInput {
  const base = { planId: call.path.planId, token: call.token };
  if (call.body.kind === "refused") {
    return base;
  }
  const stepKey = textField(call.body.body, "stepKey");
  if (stepKey === null) {
    return base;
  }
  return { ...base, stepKey };
}

function verdictOf(auth: RunAuthOutcome, route: TkRoute): TkReply | null {
  if (auth.kind === "unauthorized") {
    return failure(STATUS_UNAUTHORIZED, "unauthorized");
  }
  if (auth.kind === "forbidden" || !route.roles.includes(auth.run.role)) {
    return failure(STATUS_FORBIDDEN, "forbidden");
  }
  return null;
}

function operate(options: TkServerOptions, call: TkCall): TkReply {
  const auth = options.store.authenticateRunToken(scopeOf(call));
  const denial = verdictOf(auth, call.route);
  if (denial !== null) {
    return denial;
  }
  if (call.body.kind === "refused") {
    return call.body.reply;
  }
  if (auth.kind !== "ok") {
    return failure(STATUS_UNAUTHORIZED, "unauthorized");
  }
  return call.route.operate({
    at: options.clock.now().toISOString(),
    body: call.body.body,
    hasMemberAnswer: options.hasMemberAnswer,
    planId: call.path.planId,
    run: auth.run,
    store: options.store,
  });
}

function routeOf(req: IncomingMessage): TkFound | null {
  const path = pathOf(new URL(req.url ?? "/", "http://tk").pathname);
  if (path === null) {
    return null;
  }
  const route = TK_ROUTES.get(path.route) ?? null;
  if (route === null) {
    return null;
  }
  return { path, route };
}

function preflight(req: IncomingMessage): TkAdmitted | TkReply {
  const found = routeOf(req);
  if (found === null) {
    return failure(STATUS_NOT_FOUND, "not found");
  }
  if (req.method !== found.route.method) {
    return failure(STATUS_METHOD_NOT_ALLOWED, "method not allowed");
  }
  const token = bearerToken(req);
  if (token === null) {
    return failure(STATUS_UNAUTHORIZED, "unauthorized");
  }
  return { found, token };
}

function deliver(options: TkServerOptions, res: ServerResponse, delivery: TkDelivery): void {
  try {
    sendJson(res, delivery.reply.status, delivery.reply.body);
  } finally {
    if (delivery.reply.wrote) {
      options.onWrite(delivery.planId);
    }
  }
}

function sessionUploadPath(req: IncomingMessage): TkPath | null {
  const path = pathOf(new URL(req.url ?? "/", "http://tk").pathname);
  if (path === null) {
    return null;
  }
  if (path.route === SESSION_UPLOAD_ROUTE) {
    return path;
  }
  return null;
}

async function respondJson(options: TkServerOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const gate = preflight(req);
  if ("status" in gate) {
    sendJson(res, gate.status, gate.body);
    return;
  }
  const body = parseBody(await readRawBody(req));
  const { found, token } = gate;
  deliver(options, res, { planId: found.path.planId, reply: operate(options, { body, ...found, token }) });
}

async function respond(options: TkServerOptions, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const uploadPath = sessionUploadPath(req);
  if (uploadPath !== null) {
    await processSessionUpload({ options, path: uploadPath, req, res });
    return;
  }
  await respondJson(options, req, res);
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "request failed";
}

function failRequest(res: ServerResponse, error: unknown): void {
  if (res.writableEnded) {
    return;
  }
  if (!res.headersSent) {
    res.writeHead(STATUS_INTERNAL, { "content-type": "application/json" });
  }
  res.end(JSON.stringify({ error: errorText(error), ok: false }));
}

async function closeServer(server: Server): Promise<void> {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}

async function startTkServer(options: TkServerOptions): Promise<TkServer> {
  const server = createServer((req, res) => {
    respond(options, req, res).catch((error: unknown) => {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      failRequest(res, error);
    });
  });
  const listening = once(server, "listening");
  server.listen(ANY_PORT, LOOPBACK_HOST);
  await listening;
  const address = server.address();
  if (address === null || typeof address === "string") {
    await closeServer(server);
    throw new Error("tk server did not report an address");
  }
  return {
    close: async () => {
      await closeServer(server);
    },
    url: `http://${LOOPBACK_HOST}:${String(address.port)}`,
  };
}

export { startTkServer };
