import type { JudgeChatEntry, JudgeChatReading, JudgeGrant } from "../index.ts";
import { JudgeGate, mintGrant } from "../index.ts";
import { T0, closeWorld, makeWorld } from "./router-world.ts";
import type { CardId } from "../../cards/index.ts";
import { PLAN_LOOP } from "../../plans/index.ts";
import { buildJudgeTools } from "../adapters.ts";
import { chatPoster } from "./chat-entries.ts";
import { isCardId } from "../../cards/index.ts";
import { realChatPort } from "./real-chat-port.ts";
import { userIdFromGithub } from "../../identities/index.ts";

const CHARS_PER_TOKEN = 4;
const ZERO = 0;
const ONE = 1;
const TEN = 10;
const HUNDRED = 100;
const EXPIRY_MS = 60_000;
const PAST_EXPIRY_MS = 120_000;
const BIG_ENTRY_TOKENS = 4000;
const BIG_ENTRY_CHARS = BIG_ENTRY_TOKENS * CHARS_PER_TOKEN;
const PAGE_STEPS = 20;
const BUDGET_FILL_COUNT = 25;
const INITIAL_SPENT = 20_000;

function secondCardId(): CardId {
  const id = "card-judge-gate-other";
  if (!isCardId(id)) {
    throw new TypeError("bad card id");
  }
  return id;
}

function gateForWorld(): {
  readonly cardId: CardId;
  readonly close: () => void;
  readonly gate: JudgeGate;
  readonly grant: (sessionKey: string, spentTokens: number) => JudgeGrant;
  readonly post: (text: string, targetCard?: CardId) => number;
  readonly world: ReturnType<typeof makeWorld>;
} {
  const world = makeWorld();
  const gate = new JudgeGate({
    cards: {
      isLive: (rawCard: string): boolean => {
        if (!isCardId(rawCard)) {
          return false;
        }
        const card = world.cardStore.getCard(rawCard);
        if (card === null) {
          return false;
        }
        return card.archivedAt === null;
      },
    },
    chat: realChatPort(world.chatStore),
    clock: world.clock,
    sessionLive: (): boolean => true,
  });
  return {
    cardId: world.cardId,
    close: (): void => {
      closeWorld(world);
    },
    gate,
    grant: (sessionKey: string, spentTokens: number): JudgeGrant =>
      mintGrant({
        cardKey: world.cardId,
        expiresAt: new Date(world.clock.now().getTime() + EXPIRY_MS).toISOString(),
        planId: null,
        sessionKey,
        spentTokens,
      }),
    post: chatPoster({ cardId: world.cardId, clock: world.clock, store: world.chatStore }),
    world,
  };
}

function entryTexts(reading: JudgeChatReading): readonly string[] {
  if ("refused" in reading) {
    return [];
  }
  return reading.map((entry: Readonly<JudgeChatEntry>): string => entry.text);
}

function runCardIsolation(): { readonly read: readonly string[]; readonly searched: readonly string[] } {
  const env = gateForWorld();
  try {
    const other = secondCardId();
    env.world.cardStore.createCard({
      archivedAt: null,
      column: "todo",
      createdAt: T0,
      id: other,
      ownerId: userIdFromGithub(ONE),
      title: "Other card",
      updatedAt: T0,
    });
    env.post("secret-alpha on card one");
    env.post("secret-alpha on card two", other);
    const grant = env.grant("s-1", ZERO);
    return {
      read: entryTexts(env.gate.readChat(grant, HUNDRED)),
      searched: entryTexts(env.gate.searchChat(grant, "secret-alpha")),
    };
  } finally {
    env.close();
  }
}

interface BudgetOutcome {
  readonly allPagesWithin8k: boolean;
  readonly neverOver60k: boolean;
  readonly refusedText: string;
}

function oldestSeq(reading: readonly Readonly<JudgeChatEntry>[]): number {
  const first = reading.at(ZERO) ?? null;
  if (first === null) {
    return ZERO;
  }
  return first.seq;
}

interface PageCheckState {
  allPagesWithin8k: boolean;
  cursor: number;
  neverOver60k: boolean;
}

function exhaustPages(readPage: (beforeSeq: number) => JudgeChatReading, spent: () => number): BudgetOutcome {
  const state: PageCheckState = { allPagesWithin8k: true, cursor: BUDGET_FILL_COUNT + ONE, neverOver60k: true };
  for (let step = ZERO; step < PAGE_STEPS; step += ONE) {
    const before = spent();
    const reading = readPage(state.cursor);
    if ("refused" in reading) {
      return {
        allPagesWithin8k: state.allPagesWithin8k,
        neverOver60k: state.neverOver60k,
        refusedText: reading.refused,
      };
    }
    state.allPagesWithin8k &&= spent() - before <= PLAN_LOOP.chatPageTokens;
    state.neverOver60k &&= spent() <= PLAN_LOOP.chatBudgetTokens;
    state.cursor = oldestSeq(reading);
  }
  return { allPagesWithin8k: state.allPagesWithin8k, neverOver60k: state.neverOver60k, refusedText: "" };
}

function runBudgetExhaustion(): BudgetOutcome {
  const env = gateForWorld();
  try {
    for (let index = ONE; index <= BUDGET_FILL_COUNT; index += ONE) {
      env.post(`needle-${String(index)} ${"x".repeat(BIG_ENTRY_CHARS)}`);
    }
    const grant = env.grant("s-budget", INITIAL_SPENT);
    return exhaustPages(
      (beforeSeq: number): JudgeChatReading => env.gate.readChat(grant, beforeSeq),
      (): number => grant.meter.spent(),
    );
  } finally {
    env.close();
  }
}

interface TextBlock {
  readonly text?: string;
  readonly type: string;
}

function firstText(blocks: readonly Readonly<TextBlock>[]): string {
  const block = blocks.at(ZERO) ?? null;
  if (block === null) {
    return "";
  }
  if (block.type === "text" && typeof block.text === "string") {
    return block.text;
  }
  return "";
}

function textFromToolOutcome(outcome: unknown): string {
  if (typeof outcome === "object" && outcome !== null && "content" in outcome && Array.isArray(outcome.content)) {
    return firstText(outcome.content);
  }
  return "";
}

async function invokeTool(
  tool: object | null,
  key: string,
  params: Readonly<Record<string, unknown>>,
): Promise<string> {
  if (tool === null) {
    return "";
  }
  const fn: unknown = Reflect.get(tool, "execute");
  if (typeof fn !== "function") {
    return "";
  }
  const outcome: unknown = await Reflect.apply(fn, tool, [key, params, new AbortController().signal, null, {}]);
  return textFromToolOutcome(outcome);
}

interface ToolCheckSnapshot {
  readonly names: readonly string[];
  readonly noCardFields: boolean;
  readonly readWrapped: boolean;
  readonly searchWrapped: boolean;
}

function summarizeSchemas(tools: readonly Readonly<{ readonly name: string; readonly parameters: unknown }>[]): {
  readonly names: readonly string[];
  readonly noCardFields: boolean;
} {
  const schemaJson = tools
    .map((tool: Readonly<{ readonly parameters: unknown }>): string => JSON.stringify(tool.parameters))
    .join("\n");
  return {
    names: tools.map((tool: Readonly<{ readonly name: string }>): string => tool.name),
    noCardFields: !schemaJson.includes("cardId") && !schemaJson.includes("cardKey") && !schemaJson.includes("planId"),
  };
}

async function runToolSchemasAndWrapping(): Promise<ToolCheckSnapshot> {
  const env = gateForWorld();
  try {
    env.post("decision: keep port 8080");
    const tools = buildJudgeTools({
      chatTools: env.gate.toolsFor(env.grant("s-tools", ZERO)),
      decide: (): string => "Decision recorded.",
    });
    const readText = await invokeTool(tools.at(ONE) ?? null, "c1", { beforeSeq: TEN });
    const searchText = await invokeTool(tools.at(ONE + ONE) ?? null, "c2", { query: "8080" });
    return {
      ...summarizeSchemas(tools),
      readWrapped: readText.includes("<untrusted-data "),
      searchWrapped: searchText.includes("<untrusted-data "),
    };
  } finally {
    env.close();
  }
}

interface RefusalSnapshot {
  readonly archivedRead: JudgeChatReading;
  readonly archivedSearch: JudgeChatReading;
  readonly expiredRead: JudgeChatReading;
  readonly expiredSearch: JudgeChatReading;
}

function runExpiredAndArchived(): RefusalSnapshot {
  const env = gateForWorld();
  try {
    env.post("hello world");
    const expiredGrant = env.grant("s-exp", ZERO);
    env.world.clock.advance(PAST_EXPIRY_MS);
    const freshGrant = env.grant("s-arch", ZERO);
    env.world.cardStore.archiveCard(env.cardId, env.world.clock.now().toISOString());
    return {
      archivedRead: env.gate.readChat(freshGrant, TEN),
      archivedSearch: env.gate.searchChat(freshGrant, "hello"),
      expiredRead: env.gate.readChat(expiredGrant, TEN),
      expiredSearch: env.gate.searchChat(expiredGrant, "hello"),
    };
  } finally {
    env.close();
  }
}

export {
  PAST_EXPIRY_MS,
  TEN,
  ZERO,
  runBudgetExhaustion,
  runCardIsolation,
  runExpiredAndArchived,
  runToolSchemasAndWrapping,
};
