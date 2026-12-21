import type { CdpSession, UiErrorBatch } from "./types.ts";

const HTTP_ERROR_MIN = 400;
const INITIAL_SEQ = 1;
const ZERO = 0;

interface PendingRpc {
  readonly reject: (err: unknown) => void;
  readonly resolve: (res: Readonly<Record<string, unknown>>) => void;
}

interface ErrorSink {
  readonly addConsoleError: (msg: string) => void;
  readonly addException: (msg: string) => void;
  readonly addHttpError: (msg: string) => void;
  readonly drain: () => UiErrorBatch;
}

interface PacketDispatch {
  readonly onNotify: (method: string, params: Readonly<Record<string, unknown>>) => void;
  readonly onReply: (seq: number, packet: Readonly<Record<string, unknown>>) => void;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function readStrField(rec: Readonly<Record<string, unknown>>, key: string): string {
  const val = rec[key];
  if (typeof val === "string") {
    return val;
  }
  return "";
}

function readSingleConsoleArg(arg: unknown): string {
  if (!isRecord(arg)) {
    return "";
  }
  return readStrField(arg, "value") || readStrField(arg, "description");
}

function readConsoleArgs(args: unknown): string {
  if (!Array.isArray(args)) {
    return "console.error";
  }
  const parts = args.map((arg) => readSingleConsoleArg(arg)).filter((text) => text.length > ZERO);
  if (parts.length > ZERO) {
    return parts.join(" ");
  }
  return "console.error";
}

function extractExceptionDesc(details: Readonly<Record<string, unknown>>): string {
  const exc = details["exception"];
  if (isRecord(exc)) {
    const desc = readStrField(exc, "description");
    if (desc.length > ZERO) {
      return desc;
    }
  }
  return readStrField(details, "text") || "Uncaught exception";
}

function recordException(params: Readonly<Record<string, unknown>>, sink: ErrorSink): void {
  const details = params["exceptionDetails"];
  if (!isRecord(details)) {
    sink.addException("Uncaught exception");
    return;
  }
  sink.addException(extractExceptionDesc(details));
}

function recordNetwork(params: Readonly<Record<string, unknown>>, sink: ErrorSink): void {
  const resp = params["response"];
  if (!isRecord(resp)) {
    return;
  }
  const { status } = resp;
  const url = readStrField(resp, "url");
  if (typeof status === "number" && status >= HTTP_ERROR_MIN && !url.endsWith("/favicon.ico")) {
    sink.addHttpError(`${String(status)} ${url}`);
  }
}

function handleCdpNotify(method: string, params: Readonly<Record<string, unknown>>, sink: ErrorSink): void {
  if (method === "Runtime.exceptionThrown") {
    recordException(params, sink);
    return;
  }
  if (method === "Runtime.consoleAPICalled" && params["type"] === "error") {
    sink.addConsoleError(readConsoleArgs(params["args"]));
    return;
  }
  if (method === "Network.responseReceived") {
    recordNetwork(params, sink);
  }
}

function resolveRpcSlot(packet: Readonly<Record<string, unknown>>, slot: PendingRpc): void {
  const errObj = packet["error"];
  if (isRecord(errObj)) {
    slot.reject(new Error(readStrField(errObj, "message") || JSON.stringify(errObj)));
    return;
  }
  const payloadObj = packet["result"];
  if (isRecord(payloadObj)) {
    slot.resolve(payloadObj);
    return;
  }
  slot.resolve({});
}

function parseEvalValue(res: Readonly<Record<string, unknown>>): unknown {
  const excDetails = res["exceptionDetails"];
  if (isRecord(excDetails)) {
    throw new Error(extractExceptionDesc(excDetails));
  }
  const payloadObj = res["result"];
  if (isRecord(payloadObj)) {
    return payloadObj["value"];
  }
  return null;
}

function createErrorSink(): ErrorSink {
  const exceptions: string[] = [];
  const consoleErrors: string[] = [];
  const httpErrors: string[] = [];
  return {
    addConsoleError: (msg): void => {
      consoleErrors.push(msg);
    },
    addException: (msg): void => {
      exceptions.push(msg);
    },
    addHttpError: (msg): void => {
      httpErrors.push(msg);
    },
    drain: (): UiErrorBatch => ({
      consoleErrors: consoleErrors.splice(ZERO),
      exceptions: exceptions.splice(ZERO),
      httpErrors: httpErrors.splice(ZERO),
    }),
  };
}

function dispatchNotifyIfPresent(raw: Readonly<Record<string, unknown>>, dispatch: PacketDispatch): void {
  const method = readStrField(raw, "method");
  const { params } = raw;
  if (method.length > ZERO && isRecord(params)) {
    dispatch.onNotify(method, params);
  }
}

function routeRawPacket(payload: string, dispatch: PacketDispatch): void {
  const raw: unknown = JSON.parse(payload);
  if (!isRecord(raw)) {
    return;
  }
  const seq = raw["id"];
  if (typeof seq === "number") {
    dispatch.onReply(seq, raw);
    return;
  }
  dispatchNotifyIfPresent(raw, dispatch);
}

async function openWebSocket(wsUrl: string): Promise<WebSocket> {
  const deferred = Promise.withResolvers<WebSocket>();
  const socket = new WebSocket(wsUrl);
  socket.addEventListener(
    "open",
    () => {
      deferred.resolve(socket);
    },
    { once: true },
  );
  socket.addEventListener(
    "error",
    () => {
      deferred.reject(new Error(`CDP WebSocket error connecting to ${wsUrl}`));
    },
    { once: true },
  );
  return deferred.promise;
}

function attachPacketDispatch(socket: Readonly<WebSocket>, dispatch: PacketDispatch): void {
  socket.addEventListener("message", (frame: Readonly<{ readonly data: unknown }>) => {
    routeRawPacket(String(frame.data), dispatch);
  });
}

async function createCdpSession(wsUrl: string): Promise<CdpSession> {
  const socket = await openWebSocket(wsUrl);
  let nextSeq = INITIAL_SEQ;
  const pending = new Map<number, PendingRpc>();
  const sink = createErrorSink();
  attachPacketDispatch(socket, {
    onNotify: (method, params) => {
      handleCdpNotify(method, params, sink);
    },
    onReply: (seq, packet) => {
      const slot = pending.get(seq);
      if (slot) {
        pending.delete(seq);
        resolveRpcSlot(packet, slot);
      }
    },
  });

  async function send(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
  ): Promise<Readonly<Record<string, unknown>>> {
    const seq = nextSeq;
    nextSeq += INITIAL_SEQ;
    const deferred = Promise.withResolvers<Readonly<Record<string, unknown>>>();
    pending.set(seq, { reject: deferred.reject, resolve: deferred.resolve });
    socket.send(JSON.stringify({ id: seq, method, params }));
    return deferred.promise;
  }

  async function evalJson(expression: string): Promise<unknown> {
    const res = await send("Runtime.evaluate", {
      awaitPromise: true,
      expression: `(() => { ${expression} })()`,
      returnByValue: true,
    });
    return parseEvalValue(res);
  }

  return {
    close: (): void => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.close();
      }
    },
    drainErrors: (): UiErrorBatch => sink.drain(),
    evalJson,
    send,
  };
}

export { createCdpSession };
