import type { BehavioralControl } from "../../testing/index.ts";

const CHAT_UNIT_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/chat/tests/chat.test.ts",
];
const ORDER_SLIP_CMD: readonly string[] = [
  "node",
  "node_modules/vitest/vitest.mjs",
  "run",
  "--project",
  "app",
  "modules/chat/tests/order-slip.test.ts",
];

const controls: readonly BehavioralControl[] = [
  {
    command: CHAT_UNIT_CMD,
    expectFailure: "flattens reply-to-reply onto parent and parses @waiter outside code spans",
    file: "modules/chat/lib/service.ts",
    name: "chat/allow-nested-reply",
    next: '      const referenced = this.store.getEntry(input.cardId, input.replyToId);\n      if (referenced === null) return { ok: false, reason: "invalid-reply-target" };\n      resolvedReplyToId = referenced.id;\n    }\n    const rawId = this.ids.next();',
    old: '      const referenced = this.store.getEntry(input.cardId, input.replyToId);\n      if (referenced === null) return { ok: false, reason: "invalid-reply-target" };\n      resolvedReplyToId = referenced.replyToId ?? referenced.id;\n    }\n    const rawId = this.ids.next();',
  },
  {
    command: ORDER_SLIP_CMD,
    expectFailure: "returns the original entry before validating changed text or resolving a reply",
    file: "modules/chat/lib/service.ts",
    name: "chat/skip-order-slip-dedupe",
    next: "    const saved = this.store.getEntryByOrderSlip(cardId, authorId, orderSlip);\n    if (false && saved !== null) return { ok: true, entry: saved, repeated: true };",
    old: "    const saved = this.store.getEntryByOrderSlip(cardId, authorId, orderSlip);\n    if (saved !== null) return { ok: true, entry: saved, repeated: true };",
  },
  {
    command: CHAT_UNIT_CMD,
    expectFailure: "flattens reply-to-reply onto parent and parses @waiter outside code spans",
    file: "modules/chat/lib/waiter-mention.ts",
    name: "chat/mention-inside-code-span",
    next: "  const withoutCode = withoutFences;",
    old: '  const withoutCode = withoutFences.replaceAll(INLINE_CODE_SPAN, " ");',
  },
  {
    command: CHAT_UNIT_CMD,
    expectFailure: null,
    file: "modules/chat/lib/service.ts",
    name: "chat/positive-empty-text-check",
    next: '    if (input.text.trim().length === 0) return { ok: false, reason: "empty-text" };',
    old: '    if (input.text.trim() === "") return { ok: false, reason: "empty-text" };',
  },
];

export { controls };
