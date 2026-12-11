import type { JudgeMove, JudgeOutcome } from "../contract.ts";
import { ProcessCrash } from "../../../platform/index.ts";

const JUDGE_NUDGE = "Call the decide tool now with one move for each pending ping.";
const ABORT_GRACE_MS = 10_000;
const ACCEPT_SETTLE_MS = 50;

interface JudgeSessionLike {
  readonly prompt: (text: string) => Promise<void>;
  readonly waitForIdle: () => Promise<void>;
  readonly abort: () => void;
  readonly dispose: () => void;
  readonly sessionFile: string | null;
  readonly tokens: number | null;
  readonly contextWindow: number;
  readonly failureDetail: () => string | null;
  readonly activeToolNames: () => string[];
}

interface AcceptedDecision {
  readonly moves: readonly JudgeMove[];
  readonly summary: string | null;
}

type SessionSignal = Readonly<Pick<AbortSignal, "aborted" | "addEventListener" | "removeEventListener">>;

interface RunSessionInput {
  readonly lateCrash: () => ProcessCrash | null;
  readonly missingSummary?: () => boolean;
  readonly onLateCrash: (crash: Readonly<ProcessCrash>) => void;
  readonly session: JudgeSessionLike;
  readonly prompt: string;
  readonly control: { readonly signal: SessionSignal };
  readonly accepted: () => AcceptedDecision | null;
  readonly acceptedSignal: Promise<unknown>;
}

interface OutcomeForInput {
  readonly accepted: AcceptedDecision | null;
  readonly aborted: boolean;
  readonly failure: string | null;
  readonly missingSummary?: boolean;
  readonly promptError: string | null;
  readonly sessionFile: string | null;
  readonly tokens: number | null;
}

function noDecideOutcome(args: Readonly<OutcomeForInput>): JudgeOutcome {
  if (args.missingSummary === true) {
    return {
      detail: "decide carried no summary though chat was not shown",
      missingSummary: true,
      ok: false,
      reason: "no-decide",
      sessionFile: args.sessionFile,
    };
  }
  return {
    detail: "the session settled without calling decide",
    ok: false,
    reason: "no-decide",
    sessionFile: args.sessionFile,
  };
}

function outcomeFor(args: Readonly<OutcomeForInput>): JudgeOutcome {
  if (args.aborted) {
    return { detail: "aborted by the caller", ok: false, reason: "aborted", sessionFile: args.sessionFile };
  }
  if (args.accepted !== null) {
    return {
      moves: [...args.accepted.moves],
      ok: true,
      sessionFile: args.sessionFile,
      summary: args.accepted.summary,
      tokens: args.tokens,
    };
  }
  if (args.promptError !== null) {
    return { detail: args.promptError, ok: false, reason: "error", sessionFile: args.sessionFile };
  }
  if (args.failure !== null) {
    return { detail: args.failure, ok: false, reason: "error", sessionFile: args.sessionFile };
  }
  return noDecideOutcome(args);
}

function rethrowIfCrashed(args: Readonly<RunSessionInput>): void {
  const crash = args.lateCrash();
  if (crash !== null) {
    throw crash;
  }
}

function turnError(
  error: unknown,
  aborted: boolean,
  onLateCrash: (crash: Readonly<ProcessCrash>) => void,
): string | null {
  if (error instanceof ProcessCrash) {
    onLateCrash(error);
    throw error;
  }
  if (aborted) {
    return null;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function tryTurn(args: Readonly<RunSessionInput>, text: string): Promise<string | null> {
  rethrowIfCrashed(args);
  if (args.control.signal.aborted) {
    return null;
  }
  try {
    await args.session.prompt(text);
    await args.session.waitForIdle();
  } catch (error) {
    return turnError(error, args.control.signal.aborted, args.onLateCrash);
  }
  return null;
}

async function turns(args: Readonly<RunSessionInput>): Promise<string | null> {
  const firstError = await tryTurn(args, args.prompt);
  if (firstError !== null || args.accepted() !== null || args.control.signal.aborted) {
    return firstError;
  }
  if (args.session.failureDetail() !== null) {
    return firstError;
  }
  return tryTurn(args, JUDGE_NUDGE);
}

async function graceAfterAbort(args: Readonly<RunSessionInput>): Promise<"grace"> {
  const outcome = Promise.withResolvers<"grace">();
  function fire(): void {
    const timer = setTimeout(() => {
      outcome.resolve("grace");
    }, ABORT_GRACE_MS);
    timer.unref();
  }
  if (args.control.signal.aborted) {
    fire();
  } else {
    args.control.signal.addEventListener("abort", fire, { once: true });
  }
  return outcome.promise;
}

interface RaceTurnInput {
  readonly onLateCrash: (crash: Readonly<ProcessCrash>) => void;
  readonly aborted: boolean;
  readonly acceptedSignal: Promise<unknown>;
  readonly grace: Promise<"grace">;
  readonly turning: Promise<string | null>;
}

async function crashWithin(args: Readonly<RaceTurnInput>): Promise<void> {
  const watched = (async (): Promise<void> => {
    try {
      await args.turning;
    } catch (error) {
      if (error instanceof ProcessCrash) {
        args.onLateCrash(error);
        throw error;
      }
    }
  })();
  const quiet = Promise.withResolvers<"quiet">();
  const timer = setTimeout(() => {
    quiet.resolve("quiet");
  }, ACCEPT_SETTLE_MS);
  try {
    await Promise.race([watched, quiet.promise]);
  } finally {
    clearTimeout(timer);
  }
}

async function raceTurn(args: Readonly<RaceTurnInput>): Promise<{ promptError: string | null; expired: boolean }> {
  if (args.aborted) {
    return { expired: false, promptError: null };
  }
  const acceptedTurn = (async (): Promise<"accepted"> => {
    await args.acceptedSignal;
    return "accepted";
  })();
  const raced = await Promise.race([args.turning, args.grace, acceptedTurn]);
  if (raced === "grace") {
    return { expired: true, promptError: null };
  }
  if (raced === "accepted") {
    await crashWithin(args);
    return { expired: false, promptError: null };
  }
  return { expired: false, promptError: raced };
}

async function runJudgeSession(args: Readonly<RunSessionInput>): Promise<JudgeOutcome> {
  function onAbort(): void {
    try {
      args.session.abort();
    } catch (error) {
      if (error instanceof ProcessCrash) {
        args.onLateCrash(error);
        throw error;
      }
    }
  }
  try {
    if (args.control.signal.aborted) {
      onAbort();
    } else {
      args.control.signal.addEventListener("abort", onAbort, { once: true });
    }
    const turn = await raceTurn({
      aborted: args.control.signal.aborted,
      acceptedSignal: args.acceptedSignal,
      grace: graceAfterAbort(args),
      onLateCrash: args.onLateCrash,
      turning: turns(args),
    });
    rethrowIfCrashed(args);
    return outcomeFor({
      aborted: turn.expired || args.control.signal.aborted,
      accepted: args.accepted(),
      failure: args.session.failureDetail(),
      missingSummary: typeof args.missingSummary === "function" && args.missingSummary(),
      promptError: turn.promptError,
      sessionFile: args.session.sessionFile,
      tokens: args.session.tokens,
    });
  } finally {
    args.control.signal.removeEventListener("abort", onAbort);
    args.session.dispose();
  }
}

export { JUDGE_NUDGE, runJudgeSession };
export type { AcceptedDecision, JudgeSessionLike };
