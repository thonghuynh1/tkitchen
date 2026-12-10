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
import { parseMoveList, validateMoves } from "../moves.ts";
import { runJudgeSession } from "./judge-turn.ts";
import { openUnlessAborted } from "./open-race.ts";
import type { JudgeSessionLike } from "./judge-turn.ts";

const JUDGE_THINKING_LEVEL = "medium";

function loadJudgeGuide(): string {
  return readFileSync(new URL("../guide.md", import.meta.url), "utf8");
}

interface JudgeSessionRequest {
  readonly modelId: string;
  readonly extensionPaths: readonly string[];
  readonly kitchenHome: string;
  readonly guide: string;
  readonly ephemeral: boolean;
  readonly onCreated: (dispose: () => void) => void;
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

const optionalBriefSchema = Type.Optional(Type.String());
const nullableStringSchema = Type.Union([Type.String(), Type.Null()]);
const optionalNullableStringSchema = Type.Optional(nullableStringSchema);
const stringArraySchema = Type.Array(Type.String());

const replyMoveSchema = Type.Object({
  kind: Type.Literal("reply"),
  text: Type.String({ description: "The reply text to post on the card" }),
  to: Type.Number({ description: "The ping sequence this move answers" }),
});
const escalateMoveSchema = Type.Object({
  kind: Type.Literal("escalate"),
  reason: Type.String({ description: "Why a person must look at this ping" }),
  to: Type.Number({ description: "The ping sequence this move answers" }),
});
const planMoveSchema = Type.Object({
  brief: optionalBriefSchema,
  kind: Type.Literal("plan"),
  to: Type.Optional(Type.Number({ description: "The owner ping sequence when opening a plan" })),
});
const reviseMoveSchema = Type.Object({ brief: optionalBriefSchema, kind: Type.Literal("revise") });
const replanMoveSchema = Type.Object({
  brief: optionalBriefSchema,
  kind: Type.Literal("replan"),
  to: Type.Number({ description: "The owner ping sequence requesting replan" }),
});
const instructMoveSchema = Type.Object({
  brief: optionalBriefSchema,
  kind: Type.Literal("instruct"),
  stepKey: Type.String(),
});
const reworkMoveSchema = Type.Object({
  brief: optionalBriefSchema,
  kind: Type.Literal("rework"),
  stepKey: Type.String(),
});
const questionMoveSchema = Type.Object({
  assumption: optionalNullableStringSchema,
  kind: Type.Literal("question"),
  options: stringArraySchema,
  recommended: optionalNullableStringSchema,
  text: Type.String(),
});
const answerMoveSchema = Type.Object({
  answer: Type.String(),
  kind: Type.Literal("answer"),
  number: Type.Number(),
  to: Type.Number({ description: "The ping sequence carrying the answer" }),
});
const decideEscalationMoveSchema = Type.Object({
  kind: Type.Literal("decide_escalation"),
  reason: Type.Union([Type.Literal("revise"), Type.Literal("submit")]),
  to: Type.Number({ description: "The owner ping sequence answering the escalation" }),
});

const moveSchema = Type.Union([
  replyMoveSchema,
  escalateMoveSchema,
  planMoveSchema,
  reviseMoveSchema,
  replanMoveSchema,
  instructMoveSchema,
  reworkMoveSchema,
  questionMoveSchema,
  answerMoveSchema,
  decideEscalationMoveSchema,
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

function parseMoves(moves: unknown): JudgeMove[] | string {
  if (!Array.isArray(moves)) {
    return "decide must carry an array of moves";
  }
  const parsed = parseMoveList(moves);
  if (parsed === null) {
    return "each move must be a valid chat move or plan move";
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
  request.onCreated(() => {
    session.dispose();
  });
  try {
    return await bindSession(session, ref, request.modelId);
  } catch (error) {
    session.dispose();
    throw error;
  }
}

interface DecideForInput {
  readonly ownerId?: JudgeInput["ownerId"];
  readonly pingAuthors?: JudgeInput["pingAuthors"];
  readonly pingSeqs: readonly number[];
  readonly planState?: JudgeInput["planState"];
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
    const validation = validateMoves(parsed, [...args.pingSeqs], {
      ownerId: args.ownerId,
      pingAuthors: args.pingAuthors,
      planState: args.planState,
    });
    if (!validation.ok) {
      return validation.error;
    }
    args.record(parsed);
    return "Decision recorded.";
  };
}

class PiJudgeRunner implements JudgeRunner {
  private readonly modelId: string | undefined;
  private readonly extensionPaths: readonly string[];
  private readonly home: string;
  private readonly sessionFactory: JudgeSessionFactory;
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly guide: string;
  private gate: Promise<boolean> | null = null;
  private lateCrash: ProcessCrash | null = null;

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

  private async openSession(
    ephemeral: boolean,
    decide: (moves: unknown) => string,
    onCreated: (dispose: () => void) => void,
  ): Promise<JudgeSessionLike> {
    if (this.modelId === undefined) {
      throw new Error("TKITCHEN_JUDGE_MODEL is not set");
    }
    return this.sessionFactory({
      decide,
      ephemeral,
      onCreated,
      extensionPaths: this.extensionPaths,
      guide: this.guide,
      kitchenHome: this.home,
      modelId: this.modelId,
    });
  }

  private async acquire(): Promise<() => void> {
    if (this.lateCrash !== null) {
      throw this.lateCrash;
    }
    if (this.gate !== null) {
      await this.gate;
      return this.acquire();
    }
    const gate = Promise.withResolvers<boolean>();
    this.gate = gate.promise;
    return (): void => {
      this.gate = null;
      gate.resolve(true);
    };
  }

  public async check(): Promise<JudgeReadiness> {
    const release = await this.acquire();
    try {
      const problem = this.problem();
      if (problem !== undefined) {
        return { ready: false, reason: problem };
      }
      return await this.openCheckSession();
    } finally {
      release();
    }
  }

  private rethrowCrash(error?: unknown, session?: JudgeSessionLike): void {
    if (error instanceof ProcessCrash) {
      this.lateCrash ??= error;
      throw error;
    }
    if (this.lateCrash !== null) {
      session?.dispose();
      throw this.lateCrash;
    }
  }

  private async openCheckSession(): Promise<JudgeReadiness> {
    let session: JudgeSessionLike;
    try {
      session = await this.openSession(
        true,
        () => "Decision recorded.",
        () => undefined,
      );
    } catch (error) {
      this.rethrowCrash(error);
      return { ready: false, reason: error instanceof Error ? error.message : String(error) };
    }
    this.rethrowCrash(undefined, session);
    const readiness: JudgeReadiness = { contextWindow: session.contextWindow, model: this.modelId ?? "", ready: true };
    session.dispose();
    return readiness;
  }

  public async run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome> {
    const release = await this.acquire();
    try {
      if (control.signal.aborted) {
        return { detail: "aborted by the caller", ok: false, reason: "aborted", sessionFile: null };
      }
      const problem = this.problem();
      if (problem !== undefined) {
        return { detail: problem, ok: false, reason: "error", sessionFile: null };
      }
      let accepted: JudgeMove[] | null = null;
      let session: JudgeSessionLike | null = null;
      const acceptedGate = Promise.withResolvers<unknown>();
      const decide = decideFor({
        accepted: () => accepted !== null,
        control,
        ownerId: input.ownerId,
        pingAuthors: input.pingAuthors,
        pingSeqs: input.pingSeqs,
        planState: input.planState,
        record: (moves) => {
          accepted = moves;
          acceptedGate.resolve("accepted");
          if (session !== null) {
            session.abort();
          }
        },
      });
      try {
        const opened = await openUnlessAborted(
          (onCreated) => this.openSession(false, decide, onCreated),
          control.signal,
          (crash) => {
            this.lateCrash ??= crash;
          },
        );
        if (opened === null) {
          return { detail: "aborted by the caller", ok: false, reason: "aborted", sessionFile: null };
        }
        session = opened;
      } catch (error) {
        this.rethrowCrash(error);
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
      this.rethrowCrash(undefined, session);
      return await runJudgeSession({
        accepted: () => accepted,
        acceptedSignal: acceptedGate.promise,
        control,
        lateCrash: () => this.lateCrash,
        onLateCrash: (crash) => {
          this.lateCrash ??= crash;
        },
        prompt: input.prompt,
        session,
      });
    } finally {
      release();
    }
  }
}

export { JUDGE_THINKING_LEVEL, loadJudgeGuide, PiJudgeRunner };
export { JUDGE_NUDGE } from "./judge-turn.ts";
export type { JudgeSessionFactory, JudgeSessionRequest, PiJudgeRunnerOptions };
