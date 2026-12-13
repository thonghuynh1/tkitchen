import type { AcceptedDecision, JudgeSessionLike } from "./judge-turn.ts";
import {
  DefaultResourceLoader,
  SessionManager,
  createAgentSession,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import {
  CHECK_ONLY_TOOLS,
  JUDGE_TOOL_NAMES,
  buildJudgeTools,
  decideFor,
  toolListProblem,
  tryFastPathOutcome,
} from "./judge-tools.ts";
import type { JudgeChatTools, JudgeInput, JudgeOutcome, JudgeReadiness, JudgeRunner } from "../contract.ts";
import { existsSync, readFileSync } from "node:fs";
import { ProcessCrash } from "../../../platform/index.ts";
import { homedir } from "node:os";
import { join } from "node:path";
import { openUnlessAborted } from "./open-race.ts";
import { runJudgeSession } from "./judge-turn.ts";
import { validateMoves } from "../moves.ts";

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
  readonly chatTools: JudgeChatTools;
  readonly decide: (moves: unknown, summary: string | null) => string;
}

interface SessionOpening {
  readonly chatTools: JudgeChatTools;
  readonly decide: (moves: unknown, summary: string | null) => string;
  readonly ephemeral: boolean;
  readonly onCreated: (dispose: () => void) => void;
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
  session.setActiveToolsByName([...JUDGE_TOOL_NAMES]);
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
  const resourceLoader = await resourceLoaderFor(request.extensionPaths, request.kitchenHome, request.guide);
  const sessionManager = request.ephemeral
    ? SessionManager.inMemory(request.kitchenHome)
    : SessionManager.create(request.kitchenHome, join(request.kitchenHome, "sessions", "judge"));
  const { session } = await createAgentSession({
    customTools: buildJudgeTools({ chatTools: request.chatTools, decide: request.decide }),
    cwd: request.kitchenHome,
    resourceLoader,
    sessionManager,
    thinkingLevel: JUDGE_THINKING_LEVEL,
    tools: [...JUDGE_TOOL_NAMES],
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

function fastPathOutcomeOf(input: JudgeInput): JudgeOutcome | null {
  return tryFastPathOutcome(
    {
      hasActivePause: input.hasActivePause === true,
      mustSummarize: input.mustSummarize,
      ownerId: input.ownerId ?? null,
      pingAuthors: input.pingAuthors ?? new Map<number, string>(),
      pingSeqs: input.pingSeqs,
      planState: input.planState ?? null,
      prompt: input.prompt,
    },
    input.chatTools.checkDecide() === null,
  );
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

  private async openSession(opening: Readonly<SessionOpening>): Promise<JudgeSessionLike> {
    if (this.modelId === undefined) {
      throw new Error("TKITCHEN_JUDGE_MODEL is not set");
    }
    return this.sessionFactory({
      chatTools: opening.chatTools,
      decide: opening.decide,
      ephemeral: opening.ephemeral,
      onCreated: opening.onCreated,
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
      session = await this.openSession({
        chatTools: CHECK_ONLY_TOOLS,
        decide: () => "Decision recorded.",
        ephemeral: true,
        onCreated: () => undefined,
      });
    } catch (error) {
      this.rethrowCrash(error);
      return { ready: false, reason: error instanceof Error ? error.message : String(error) };
    }
    this.rethrowCrash(undefined, session);
    const problem = toolListProblem(session);
    if (problem !== null) {
      session.dispose();
      return { ready: false, reason: problem };
    }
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
      const fastOutcome = fastPathOutcomeOf(input);
      if (fastOutcome !== null) {
        return fastOutcome;
      }
      let accepted: AcceptedDecision | null = null;
      let missingSummary = false;
      let session: JudgeSessionLike | null = null;
      const acceptedGate = Promise.withResolvers<unknown>();
      const decide = decideFor({
        aborted: () => control.signal.aborted,
        accepted: () => accepted !== null,
        chatTools: input.chatTools,
        mustSummarize: input.mustSummarize,
        onMissingSummary: () => {
          missingSummary = true;
        },
        record: (moves, summary) => {
          accepted = { moves, summary };
          acceptedGate.resolve("accepted");
          if (session !== null) {
            session.abort();
          }
        },
        validate: (moves) => {
          const validation = validateMoves(moves, [...input.pingSeqs], {
            hasActivePause: input.hasActivePause,
            ownerId: input.ownerId,
            pingAuthors: input.pingAuthors,
            planState: input.planState,
          });
          if (validation.ok) {
            return null;
          }
          return validation.error;
        },
      });
      try {
        const opened = await openUnlessAborted(
          (onCreated) => this.openSession({ chatTools: input.chatTools, decide, ephemeral: false, onCreated }),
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
      const toolProblem = toolListProblem(session);
      if (toolProblem !== null) {
        session.dispose();
        return { detail: toolProblem, ok: false, reason: "error", sessionFile: null };
      }
      return await runJudgeSession({
        accepted: () => accepted,
        acceptedSignal: acceptedGate.promise,
        control,
        lateCrash: () => this.lateCrash,
        missingSummary: () => missingSummary,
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
