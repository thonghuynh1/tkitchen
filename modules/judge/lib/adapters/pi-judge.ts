import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  defineTool,
  getAgentDir,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { kitchenHome } from "../../../platform/adapters.ts";
import type { JudgeInput, JudgeMove, JudgeReadiness, JudgeOutcome, JudgeRunner } from "../contract.ts";

const SYSTEM_PROMPT = [
  "You are the judge for one waiter-board card.",
  "Read the chat in the prompt and answer only by calling the decide tool exactly once.",
  "Give one move per ping sequence listed in the prompt: reply with the text to post, or escalate with the reason a person must look.",
  "Never answer with plain text instead of calling decide.",
].join("\n");

const moveSchema = Type.Union([
  Type.Object({
    kind: Type.Literal("reply"),
    to: Type.Number({ description: "The ping sequence this move answers" }),
    text: Type.String({ description: "The reply text to post on the card" }),
  }),
  Type.Object({
    kind: Type.Literal("escalate"),
    to: Type.Number({ description: "The ping sequence this move answers" }),
    reason: Type.String({ description: "Why a person must look at this ping" }),
  }),
]);

const decideSchema = Type.Object({
  moves: Type.Array(moveSchema, { description: "One move per ping sequence in the prompt" }),
});

export type JudgeProbeSignal = {
  sessionId: string;
  kind: "first-text" | "decide" | "settled" | "active-tools";
  atMs: number;
  tools?: string[];
};

export type JudgeProbeObserver = (signal: JudgeProbeSignal) => void;

type Session = Awaited<ReturnType<typeof createAgentSession>>["session"];

type OpenedSession = { session: Session; modelRef: string; contextWindow: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function splitModelRef(modelRef: string): { provider: string; modelId: string } | undefined {
  const slash = modelRef.indexOf("/");
  if (slash <= 0 || slash === modelRef.length - 1) return undefined;
  return { provider: modelRef.slice(0, slash), modelId: modelRef.slice(slash + 1) };
}

function profileDirReady(dir: string): boolean {
  if (existsSync(join(dir, ".credentials.json"))) return true;
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dir, ".claude.json"), "utf8"));
    if (!isRecord(parsed)) return false;
    if (typeof parsed["emailAddress"] === "string" && parsed["emailAddress"].trim() !== "") return true;
    return isRecord(parsed["oauthAccount"]) && Object.keys(parsed["oauthAccount"]).length > 0;
  } catch {
    return false;
  }
}

type BridgeProfile = { dir: string; provider: string };

function bridgeProfiles(env: NodeJS.ProcessEnv): BridgeProfile[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(getAgentDir(), "claude-profiles.json"), "utf8"));
    if (isRecord(parsed) && Array.isArray(parsed["profiles"])) {
      const profiles: BridgeProfile[] = [];
      for (const entry of parsed["profiles"]) {
        if (!isRecord(entry) || typeof entry["dir"] !== "string") continue;
        const provider =
          typeof entry["provider"] === "string"
            ? entry["provider"]
            : profiles.length === 0
              ? "claude-bridge"
              : `claude-bridge-${profiles.length + 1}`;
        profiles.push({ dir: entry["dir"], provider });
      }
      if (profiles.length > 0) return profiles;
    }
  } catch {}
  return [
    { dir: join(homedir(), ".claude"), provider: "claude-bridge" },
    { dir: join(homedir(), ".claude-personal"), provider: "claude-bridge-2" },
  ];
}

export class PiJudgeRunner implements JudgeRunner {
  private readonly env: NodeJS.ProcessEnv;
  private readonly observer: JudgeProbeObserver | undefined;

  constructor(env: NodeJS.ProcessEnv = process.env, observer?: JudgeProbeObserver) {
    this.env = env;
    this.observer = observer;
  }

  private modelRef(): string | undefined {
    const value = this.env["TKITCHEN_JUDGE_MODEL"];
    return value !== undefined && value.trim() !== "" ? value.trim() : undefined;
  }

  private bridgeNotReadyReason(provider: string): string | undefined {
    if (provider !== "claude-bridge" && !/^claude-bridge-\d+$/.test(provider)) return undefined;
    const profiles = bridgeProfiles(this.env);
    const index = profiles.findIndex((profile) => profile.provider === provider);
    const profile = index >= 0 ? profiles[index] : undefined;
    if (profile === undefined) return `no Claude bridge profile is registered for provider ${provider}`;
    const legacy =
      index === 0
        ? this.env["CLAUDE_PROFILE_WORK_DIR"]
        : index === 1
          ? this.env["CLAUDE_PROFILE_PERSONAL_DIR"]
          : undefined;
    const dir = this.env[`CLAUDE_PROFILE_${index + 1}_DIR`] ?? legacy ?? profile.dir;
    if (profileDirReady(dir)) return undefined;
    return `Claude bridge profile for ${provider} is not logged in (${dir}); log in with CLAUDE_CONFIG_DIR set to that folder (claude auth login)`;
  }

  private async openSession(
    sessionManager: SessionManager,
    decide: { capture(moves: JudgeMove[]): void },
  ): Promise<{ ok: true; opened: OpenedSession } | { ok: false; reason: string }> {
    const modelRef = this.modelRef();
    if (modelRef === undefined) return { ok: false, reason: "TKITCHEN_JUDGE_MODEL is not set" };
    const ref = splitModelRef(modelRef);
    if (ref === undefined)
      return { ok: false, reason: `TKITCHEN_JUDGE_MODEL is not a provider/model ref: ${modelRef}` };
    const home = kitchenHome(this.env);
    const extensions = (this.env["TKITCHEN_JUDGE_EXTENSIONS"] ?? "")
      .split(delimiter)
      .map((part) => part.trim())
      .filter((part) => part !== "");
    const decideTool = defineTool({
      name: "decide",
      label: "Decide",
      description: "Record the judge's decision: one move per ping sequence in the prompt, then stop.",
      promptSnippet: "Call decide exactly once with one move per ping, then stop.",
      parameters: decideSchema,
      execute: (_toolCallId, params) => {
        decide.capture(params.moves);
        return Promise.resolve({
          content: [{ type: "text", text: "Decision recorded." }],
          details: {},
        });
      },
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: home,
      agentDir: getAgentDir(),
      additionalExtensionPaths: extensions,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      systemPrompt: SYSTEM_PROMPT,
    });
    await resourceLoader.reload();
    const { session } = await createAgentSession({
      cwd: home,
      resourceLoader,
      sessionManager,
      tools: ["decide"],
      customTools: [decideTool],
    });
    try {
      await session.bindExtensions({});
      const model = session.modelRuntime.getModel(ref.provider, ref.modelId);
      if (model === undefined) {
        session.dispose();
        return {
          ok: false,
          reason: `model ${modelRef} could not be resolved (check TKITCHEN_JUDGE_EXTENSIONS and the provider registration)`,
        };
      }
      if (session.model?.provider !== model.provider || session.model?.id !== model.id) {
        await session.setModel(model);
      }
      return { ok: true, opened: { session, modelRef, contextWindow: model.contextWindow } };
    } catch (error) {
      session.dispose();
      throw error;
    }
  }

  async check(): Promise<JudgeReadiness> {
    const modelRef = this.modelRef();
    if (modelRef === undefined) return { ready: false, reason: "TKITCHEN_JUDGE_MODEL is not set" };
    const ref = splitModelRef(modelRef);
    if (ref === undefined)
      return { ready: false, reason: `TKITCHEN_JUDGE_MODEL is not a provider/model ref: ${modelRef}` };
    let outcome: Awaited<ReturnType<PiJudgeRunner["openSession"]>>;
    try {
      outcome = await this.openSession(SessionManager.inMemory(kitchenHome(this.env)), { capture: () => {} });
    } catch (error) {
      return { ready: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (!outcome.ok) return { ready: false, reason: outcome.reason };
    const { session, contextWindow } = outcome.opened;
    try {
      if (!session.modelRuntime.hasConfiguredAuth(ref.provider) && !/^claude-bridge/.test(ref.provider)) {
        return { ready: false, reason: `no credentials configured for provider ${ref.provider}` };
      }
      const notReady = this.bridgeNotReadyReason(ref.provider);
      if (notReady !== undefined) return { ready: false, reason: notReady };
      return { ready: true, model: modelRef, contextWindow };
    } finally {
      session.dispose();
    }
  }

  private profileGate(session: Session): JudgeOutcome | undefined {
    const ref = splitModelRef(this.modelRef() ?? "");
    if (ref === undefined) return undefined;
    const notReady = this.bridgeNotReadyReason(ref.provider);
    if (notReady === undefined) return undefined;
    session.dispose();
    return { ok: false, reason: "error", detail: notReady, sessionFile: null };
  }

  private assistantFailure(session: Session, sessionFile: string | null): JudgeOutcome | undefined {
    const lastAssistant = [...session.messages].reverse().find((entry) => entry.role === "assistant");
    if (lastAssistant === undefined || !isRecord(lastAssistant) || lastAssistant["stopReason"] !== "error")
      return undefined;
    const detail = lastAssistant["errorMessage"];
    return {
      ok: false,
      reason: "error",
      detail: typeof detail === "string" ? detail : "the model run failed",
      sessionFile,
    };
  }

  async run(input: JudgeInput, control: { signal: AbortSignal }): Promise<JudgeOutcome> {
    const startedMs = performance.now();
    let moves: JudgeMove[] | undefined;
    let outcome: Awaited<ReturnType<PiJudgeRunner["openSession"]>>;
    try {
      outcome = await this.openSession(
        SessionManager.create(kitchenHome(this.env), join(kitchenHome(this.env), "sessions", "judge")),
        {
          capture: (captured) => {
            moves = captured;
            this.observer?.({ sessionId: input.sessionId, kind: "decide", atMs: performance.now() - startedMs });
          },
        },
      );
    } catch (error) {
      return {
        ok: false,
        reason: "error",
        detail: error instanceof Error ? error.message : String(error),
        sessionFile: null,
      };
    }
    if (!outcome.ok) {
      return { ok: false, reason: "error", detail: outcome.reason, sessionFile: null };
    }
    const { session } = outcome.opened;
    const gated = this.profileGate(session);
    if (gated !== undefined) return gated;
    this.observer?.({
      sessionId: input.sessionId,
      kind: "active-tools",
      atMs: performance.now() - startedMs,
      tools: session.getActiveToolNames(),
    });
    let firstTextAtMs: number | undefined;
    const unsubscribe = session.subscribe((update) => {
      if (
        firstTextAtMs === undefined &&
        update.type === "message_update" &&
        update.assistantMessageEvent.type === "text_delta" &&
        update.assistantMessageEvent.delta.trim() !== ""
      ) {
        firstTextAtMs = performance.now() - startedMs;
        this.observer?.({ sessionId: input.sessionId, kind: "first-text", atMs: firstTextAtMs });
      }
    });
    const onAbort = (): void => {
      void session.abort();
    };
    if (control.signal.aborted) onAbort();
    else control.signal.addEventListener("abort", onAbort, { once: true });
    let promptError: string | undefined;
    try {
      await session.prompt(input.prompt);
      await session.waitForIdle();
    } catch (error) {
      promptError = error instanceof Error ? error.message : String(error);
    } finally {
      control.signal.removeEventListener("abort", onAbort);
      unsubscribe();
    }
    this.observer?.({ sessionId: input.sessionId, kind: "settled", atMs: performance.now() - startedMs });
    const sessionFile = session.sessionFile ?? null;
    const stats = session.getSessionStats();
    const tokens = stats.tokens.total > 0 ? stats.tokens.total : null;
    const failure = this.assistantFailure(session, sessionFile);
    session.dispose();
    if (control.signal.aborted) {
      return { ok: false, reason: "aborted", detail: "aborted by the caller", sessionFile };
    }
    if (moves !== undefined) return { ok: true, moves, tokens, sessionFile };
    if (promptError !== undefined) return { ok: false, reason: "error", detail: promptError, sessionFile };
    if (failure !== undefined) return failure;
    return { ok: false, reason: "no-decide", detail: "the session settled without calling decide", sessionFile };
  }
}
