import {
  DefaultResourceLoader,
  SessionManager,
  createAgentSession,
  defineTool,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { JudgeInput, JudgeMove, JudgeOutcome, JudgeReadiness, JudgeRunner } from "../contract.ts";
import { ProcessCrash } from "../../../platform/index.ts";
import { existsSync, readFileSync } from "node:fs";
import { Type } from "typebox";
import { homedir } from "node:os";
import { join } from "node:path";
import { validateMoves } from "../moves.ts";

const JUDGE_NUDGE = "Call the decide tool now with one move for each pending ping.";
const JUDGE_THINKING_LEVEL = "medium";
const ABORT_GRACE_MS = 10_000;

function loadJudgeGuide(): string {
  return readFileSync(new URL("../guide.md", import.meta.url), "utf8");
}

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

interface JudgeSessionRequest {
  readonly modelId: string;
  readonly extensionPaths: readonly string[];
  readonly kitchenHome: string;
  readonly guide: string;
  readonly ephemeral: boolean;
  readonly decide: (moves: unknown) => string;
}

type JudgeSessionFactory = (request: JudgeSessionRequest) => Promise<JudgeSessionLike>;

interface PiJudgeRunnerOptions {
  readonly modelId?: string | undefined;
  readonly extensionPaths?: readonly string[];
  readonly kitchenHome: string;
  readonly sessionFactory?: JudgeSessionFactory | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly guide?: string | undefined;
}

const moveSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("reply"),
    text: Type.String({ description: "The reply text to post on the card" }),
    to: Type.Number({ description: "The ping sequence this move answers" }),
  }),
  Type.Object({
    kind: Type.Literal("escalate"),
    reason: Type.String({ description: "Why a person must look at this ping" }),
    to: Type.Number({ description: "The ping sequence this move answers" }),
  }),
]);

const decideSchema = Type.Object({
  moves: Type.Array(moveSchema, { description: "One move per ping sequence in the prompt" }),
});

type Session = Awaited<ReturnType<typeof createAgentSession>>["session"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

interface ModelRef {
  readonly provider: string;
  readonly modelPart: string;
}

function splitModelRef(modelRef: string): ModelRef | undefined {
  const slash = modelRef.indexOf("/");
  if (slash <= 0 || slash === modelRef.length - 1) {
    return undefined;
  }
  return { modelPart: modelRef.slice(slash + 1), provider: modelRef.slice(0, slash) };
}

function readJson(path: string): unknown {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    return parsed;
  } catch {
    return undefined;
  }
}

function profileHasIdentity(email: unknown, account: unknown): boolean {
  if (typeof email === "string" && email.trim() !== "") {
    return true;
  }
  return isRecord(account) && Object.keys(account).length > 0;
}

function profileDirReady(dir: string): boolean {
  if (existsSync(join(dir, ".credentials.json"))) {
    return true;
  }
  const parsed: unknown = readJson(join(dir, ".claude.json"));
  if (!isRecord(parsed)) {
    return false;
  }
  return profileHasIdentity(parsed["emailAddress"], parsed["oauthAccount"]);
}

interface BridgeProfile {
  readonly dir: string;
  readonly provider: string;
}

function profileFromEntry(entry: unknown, position: number): BridgeProfile | null {
  if (!isRecord(entry) || typeof entry["dir"] !== "string") {
    return null;
  }
  let providerName = `claude-bridge-${position + 1}`;
  if (position === 0) {
    providerName = "claude-bridge";
  }
  const rawProvider: unknown = entry["provider"];
  if (typeof rawProvider === "string") {
    providerName = rawProvider;
  }
  return { dir: entry["dir"], provider: providerName };
}

function bridgeProfiles(): BridgeProfile[] {
  const parsed: unknown = readJson(join(getAgentDir(), "claude-profiles.json"));
  if (isRecord(parsed) && Array.isArray(parsed["profiles"])) {
    const profiles: BridgeProfile[] = [];
    for (const [position, entry] of parsed["profiles"].entries()) {
      const profile = profileFromEntry(entry, position);
      if (profile !== null) {
        profiles.push(profile);
      }
    }
    if (profiles.length > 0) {
      return profiles;
    }
  }
  return [
    { dir: join(homedir(), ".claude"), provider: "claude-bridge" },
    { dir: join(homedir(), ".claude-personal"), provider: "claude-bridge-2" },
  ];
}

function legacyBridgeDir(env: Readonly<Record<string, string | undefined>>, index: number): string | undefined {
  if (index === 0) {
    return env["CLAUDE_PROFILE_WORK_DIR"];
  }
  if (index === 1) {
    return env["CLAUDE_PROFILE_PERSONAL_DIR"];
  }
  return undefined;
}

function bridgeDir(env: Readonly<Record<string, string | undefined>>, provider: string): string | null {
  const profiles = bridgeProfiles();
  const index = profiles.findIndex((profile) => profile.provider === provider);
  const profile = profiles.find((entry) => entry.provider === provider);
  if (index === -1 || profile === undefined) {
    return null;
  }
  return env[`CLAUDE_PROFILE_${index + 1}_DIR`] ?? legacyBridgeDir(env, index) ?? profile.dir;
}

function bridgeNotReadyReason(env: Readonly<Record<string, string | undefined>>, provider: string): string | undefined {
  if (provider !== "claude-bridge" && !/^claude-bridge-\d+$/u.test(provider)) {
    return undefined;
  }
  const dir = bridgeDir(env, provider);
  if (dir === null) {
    return `no Claude bridge profile is registered for provider ${provider}`;
  }
  if (profileDirReady(dir)) {
    return undefined;
  }
  return `Claude bridge profile for ${provider} is not logged in (${dir}); log in with CLAUDE_CONFIG_DIR set to that folder (claude auth login)`;
}

function parseMove(move: unknown): JudgeMove | string {
  if (!isRecord(move) || typeof move["to"] !== "number") {
    return "each move needs a ping seq in its to field";
  }
  if (move["kind"] === "reply" && typeof move["text"] === "string") {
    return { kind: "reply", text: move["text"], to: move["to"] };
  }
  if (move["kind"] === "escalate" && typeof move["reason"] === "string") {
    return { kind: "escalate", reason: move["reason"], to: move["to"] };
  }
  return "each move must be a reply with text or an escalate with a reason";
}

function parseMoves(moves: unknown): JudgeMove[] | string {
  if (!Array.isArray(moves)) {
    return "decide must carry exactly one move per ping";
  }
  const parsed: JudgeMove[] = [];
  for (const move of moves) {
    const item = parseMove(move);
    if (typeof item === "string") {
      return item;
    }
    parsed.push(item);
  }
  return parsed;
}

function wrapRealSession(session: Session, contextWindow: number): JudgeSessionLike {
  return {
    abort: (): void => {
      void session.abort();
    },
    activeToolNames: () => session.getActiveToolNames(),
    contextWindow,
    dispose: (): void => {
      session.dispose();
    },
    failureDetail: (): string | null => {
      const lastAssistant = [...session.messages].reverse().find((entry) => entry.role === "assistant");
      if (lastAssistant === undefined || !isRecord(lastAssistant) || lastAssistant["stopReason"] !== "error") {
        return null;
      }
      const detail = lastAssistant["errorMessage"];
      return typeof detail === "string" ? detail : "the model run failed";
    },
    prompt: async (text): Promise<void> => {
      await session.prompt(text);
    },
    get sessionFile(): string | null {
      return session.sessionFile ?? null;
    },
    get tokens(): number | null {
      const { tokens } = session.getSessionStats();
      return tokens.total > 0 ? tokens.total : null;
    },
    waitForIdle: async (): Promise<void> => {
      await session.waitForIdle();
    },
  };
}

async function resourceLoaderFor(
  extensionPaths: readonly string[],
  home: string,
  guide: string,
): Promise<DefaultResourceLoader> {
  const resourceLoader = new DefaultResourceLoader({
    additionalExtensionPaths: [...extensionPaths],
    agentDir: getAgentDir(),
    cwd: home,
    noContextFiles: true,
    noExtensions: true,
    noPromptTemplates: true,
    noSkills: true,
    noThemes: true,
    systemPrompt: guide,
  });
  await resourceLoader.reload();
  return resourceLoader;
}

async function bindSession(session: Session, ref: ModelRef, refText: string): Promise<JudgeSessionLike> {
  await session.bindExtensions({});
  const model = session.modelRuntime.getModel(ref.provider, ref.modelPart);
  if (model === undefined) {
    throw new Error(
      `model ${refText} could not be resolved (check TKITCHEN_JUDGE_EXTENSIONS and the provider registration)`,
    );
  }
  const current = session.model;
  if (current === undefined || current.provider !== model.provider || current.id !== model.id) {
    await session.setModel(model);
  }
  session.setThinkingLevel(JUDGE_THINKING_LEVEL);
  return wrapRealSession(session, model.contextWindow);
}

async function openRealSession(request: JudgeSessionRequest): Promise<JudgeSessionLike> {
  const ref = splitModelRef(request.modelId);
  if (ref === undefined) {
    throw new Error(`TKITCHEN_JUDGE_MODEL is not a provider/model ref: ${request.modelId}`);
  }
  const decideTool = defineTool({
    description: "Record the judge's decision: one move per ping sequence in the prompt, then stop.",
    execute: async (_toolCallId, params) => {
      const text = request.decide(params.moves);
      return { content: [{ text, type: "text" as const }], details: {} };
    },
    label: "Decide",
    name: "decide",
    parameters: decideSchema,
    promptSnippet: "Call decide exactly once with one move per ping, then stop.",
  });

  const resourceLoader = await resourceLoaderFor(request.extensionPaths, request.kitchenHome, request.guide);
  const sessionManager = request.ephemeral
    ? SessionManager.inMemory(request.kitchenHome)
    : SessionManager.create(request.kitchenHome, join(request.kitchenHome, "sessions", "judge"));
  const { session } = await createAgentSession({
    customTools: [decideTool],
    cwd: request.kitchenHome,
    resourceLoader,
    sessionManager,
    thinkingLevel: JUDGE_THINKING_LEVEL,
    tools: ["decide"],
  });
  try {
    return await bindSession(session, ref, request.modelId);
  } catch (error) {
    session.dispose();
    throw error;
  }
}

interface DecideForInput {
  readonly pingSeqs: readonly number[];
  readonly control: { readonly signal: AbortSignal };
  readonly record: (moves: JudgeMove[]) => void;
  readonly accepted: () => boolean;
}

function decideFor(args: DecideForInput): (moves: unknown) => string {
  return (moves: unknown): string => {
    if (args.control.signal.aborted) {
      return "The session was aborted; this decision is ignored.";
    }
    if (args.accepted()) {
      return "Decision already recorded.";
    }
    const parsed = parseMoves(moves);
    if (typeof parsed === "string") {
      return parsed;
    }
    const validation = validateMoves(parsed, [...args.pingSeqs]);
    if (!validation.ok) {
      return validation.error;
    }
    args.record(parsed);
    return "Decision recorded.";
  };
}

interface OutcomeForInput {
  readonly accepted: JudgeMove[] | undefined;
  readonly aborted: boolean;
  readonly failure: string | null;
  readonly promptError: string | null;
  readonly sessionFile: string | null;
  readonly tokens: number | null;
}

function outcomeFor(args: OutcomeForInput): JudgeOutcome {
  if (args.aborted) {
    return { detail: "aborted by the caller", ok: false, reason: "aborted", sessionFile: args.sessionFile };
  }
  if (args.accepted !== undefined) {
    return { moves: args.accepted, ok: true, sessionFile: args.sessionFile, tokens: args.tokens };
  }
  if (args.promptError !== null) {
    return { detail: args.promptError, ok: false, reason: "error", sessionFile: args.sessionFile };
  }
  if (args.failure !== null) {
    return { detail: args.failure, ok: false, reason: "error", sessionFile: args.sessionFile };
  }
  return {
    detail: "the session settled without calling decide",
    ok: false,
    reason: "no-decide",
    sessionFile: args.sessionFile,
  };
}

interface RunSessionInput {
  readonly session: JudgeSessionLike;
  readonly prompt: string;
  readonly control: { readonly signal: AbortSignal };
  readonly accepted: () => JudgeMove[] | undefined;
  readonly acceptedSignal: Promise<unknown>;
}

async function tryTurn(args: RunSessionInput, text: string): Promise<string | null> {
  if (args.control.signal.aborted) return null;
  try {
    await args.session.prompt(text);
    await args.session.waitForIdle();
  } catch (error) {
    if (error instanceof ProcessCrash) throw error;
    if (!args.control.signal.aborted) {
      return error instanceof Error ? error.message : String(error);
    }
  }
  return null;
}

async function turns(args: RunSessionInput): Promise<string | null> {
  const firstError = await tryTurn(args, args.prompt);
  const shouldNudge =
    args.accepted() === undefined &&
    !args.control.signal.aborted &&
    firstError === null &&
    args.session.failureDetail() === null;
  if (!shouldNudge) {
    return firstError;
  }
  return tryTurn(args, JUDGE_NUDGE);
}

function graceAfterAbort(args: RunSessionInput): Promise<"grace"> {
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

async function raceTurn(args: {
  readonly aborted: boolean;
  readonly acceptedSignal: Promise<unknown>;
  readonly grace: Promise<"grace">;
  readonly turning: Promise<string | null>;
}): Promise<{ promptError: string | null; expired: boolean }> {
  if (args.aborted) {
    return { expired: false, promptError: null };
  }
  const raced = await Promise.race([args.turning, args.grace, args.acceptedSignal.then(() => "accepted" as const)]);
  if (raced === "grace") {
    return { expired: true, promptError: null };
  }
  if (raced === "accepted") {
    return { expired: false, promptError: null };
  }
  return { expired: false, promptError: raced };
}

async function runSession(args: RunSessionInput): Promise<JudgeOutcome> {
  const onAbort = (): void => {
    args.session.abort();
  };
  if (args.control.signal.aborted) {
    onAbort();
  } else {
    args.control.signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const turn = await raceTurn({
      aborted: args.control.signal.aborted,
      acceptedSignal: args.acceptedSignal,
      grace: graceAfterAbort(args),
      turning: turns(args),
    });
    return outcomeFor({
      accepted: args.accepted(),
      aborted: turn.expired || args.control.signal.aborted,
      failure: args.session.failureDetail(),
      promptError: turn.promptError,
      sessionFile: args.session.sessionFile,
      tokens: args.session.tokens,
    });
  } finally {
    args.control.signal.removeEventListener("abort", onAbort);
    args.session.dispose();
  }
}

class PiJudgeRunner implements JudgeRunner {
  private readonly modelId: string | undefined;
  private readonly extensionPaths: readonly string[];
  private readonly home: string;
  private readonly sessionFactory: JudgeSessionFactory;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly guide: string;
  private activeRun: Promise<JudgeOutcome> | null = null;

  public constructor(options: PiJudgeRunnerOptions) {
    const model = options.modelId === undefined ? undefined : options.modelId.trim();
    this.modelId = model === undefined || model === "" ? undefined : model;
    this.extensionPaths = options.extensionPaths ?? [];
    this.home = options.kitchenHome;
    this.env = options.env ?? process.env;
    this.guide = options.guide ?? loadJudgeGuide();
    this.sessionFactory = options.sessionFactory ?? openRealSession;
  }

  private problem(): string | undefined {
    if (this.modelId === undefined) {
      return "TKITCHEN_JUDGE_MODEL is not set";
    }
    const ref = splitModelRef(this.modelId);
    if (ref === undefined) {
      return `TKITCHEN_JUDGE_MODEL is not a provider/model ref: ${this.modelId}`;
    }
    return bridgeNotReadyReason(this.env, ref.provider);
  }

  private async openSession(ephemeral: boolean, decide: (moves: unknown) => string): Promise<JudgeSessionLike> {
    if (this.modelId === undefined) {
      throw new Error("TKITCHEN_JUDGE_MODEL is not set");
    }
    if (this.activeRun !== null) {
      try {
        await this.activeRun;
      } catch (error) {
        if (error instanceof ProcessCrash) {
          throw error;
        }
      }
    }
    return this.sessionFactory({
      decide,
      ephemeral,
      extensionPaths: this.extensionPaths,
      guide: this.guide,
      kitchenHome: this.home,
      modelId: this.modelId,
    });
  }

  public async check(): Promise<JudgeReadiness> {
    const problem = this.problem();
    if (problem !== undefined) {
      return { ready: false, reason: problem };
    }
    return this.openCheckSession();
  }

  private async openCheckSession(): Promise<JudgeReadiness> {
    let session: JudgeSessionLike;
    try {
      session = await this.openSession(true, () => "Decision recorded.");
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      return { ready: false, reason: error instanceof Error ? error.message : String(error) };
    }
    const readiness: JudgeReadiness = { contextWindow: session.contextWindow, model: this.modelId ?? "", ready: true };
    session.dispose();
    return readiness;
  }

  public async run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome> {
    const problem = this.problem();
    if (problem !== undefined) {
      return { detail: problem, ok: false, reason: "error", sessionFile: null };
    }
    let accepted: JudgeMove[] | undefined;
    let opened: JudgeSessionLike | null = null;
    const acceptedGate = Promise.withResolvers<unknown>();
    const decide = decideFor({
      accepted: () => accepted !== undefined,
      control,
      pingSeqs: input.pingSeqs,
      record: (moves) => {
        accepted = moves;
        acceptedGate.resolve("accepted");
        if (opened !== null) {
          opened.abort();
        }
      },
    });
    let session: JudgeSessionLike;
    try {
      session = await this.openSession(false, decide);
      opened = session;
    } catch (error) {
      if (error instanceof ProcessCrash) {
        throw error;
      }
      if (control.signal.aborted) {
        return { detail: "aborted by the caller", ok: false, reason: "aborted", sessionFile: null };
      }
      return {
        detail: error instanceof Error ? error.message : String(error),
        ok: false,
        reason: "error",
        sessionFile: null,
      };
    }
    const running = runSession({
      accepted: () => accepted,
      acceptedSignal: acceptedGate.promise,
      control,
      prompt: input.prompt,
      session,
    });
    this.activeRun = running;
    try {
      return await running;
    } finally {
      this.activeRun = null;
    }
  }
}

export { JUDGE_NUDGE, JUDGE_THINKING_LEVEL, loadJudgeGuide, PiJudgeRunner };
export type { JudgeSessionFactory, JudgeSessionLike, JudgeSessionRequest, PiJudgeRunnerOptions };
