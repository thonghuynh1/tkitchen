import type { JudgeChatTools } from "../index.ts";

const PING_SEQ = 3;

export const openChatTools: JudgeChatTools = {
  checkDecide: () => null,
  readChat: () => [],
  searchChat: () => [],
};

export const judgeInput = {
  cardId: "card-1",
  chatTools: openChatTools,
  mustSummarize: false,
  pingSeqs: [PING_SEQ],
  prompt: "judge this",
  sessionId: "s1",
};
