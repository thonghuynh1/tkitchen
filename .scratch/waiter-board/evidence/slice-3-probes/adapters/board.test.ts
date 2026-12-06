import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { runCli } from "../../../../../modules/cli/adapters.ts";
import { SqliteChatStore } from "../../../../../modules/chat/adapters.ts";
import { ChatService, isChatEntryId } from "../../../../../modules/chat/index.ts";
import { userIdFromGithub } from "../../../../../modules/identities/index.ts";
import { JudgeRouter } from "../../../../../modules/judge/index.ts";
import { closeWorld, makeWorld } from "../../../../../modules/judge/tests/router-world.ts";
import { InMemoryLiveHub } from "../../../../../modules/live/index.ts";
import { SystemIds } from "../../../../../modules/platform/adapters.ts";
import { Deliverer, waiterPingId } from "../../../../../modules/waiter/index.ts";

// Same Pi substitution and in-process SIGTERM as modules/cli/tests/board-judge.test.ts.
const pi = vi.hoisted(() => ({ check: vi.fn(), run: vi.fn() }));
vi.mock("../../../../../modules/judge/adapters.ts", () => ({
  PiJudgeRunner: class { check = pi.check; run = pi.run; },
  loadJudgeGuide: () => "fake guide",
}));
const ready = { ready: true, model: "fake", contextWindow: 100_000 };
const printedBoardUrl = (calls: unknown[][]) => calls.some(([line]) => String(line).startsWith("board at "));

function boot() {
  expect(existsSync(join("dist", "web", "index.html"))).toBe(true); // Do not build in this probe.
  const world = makeWorld();
  const lock = join(world.dir, "board.lock");
  vi.stubEnv("TKITCHEN_HOME", world.dir);
  vi.stubEnv("TKITCHEN_GITHUB_CLIENT_ID", "fake-client");
  vi.stubEnv("TKITCHEN_GITHUB_CLIENT_SECRET", "fake-secret");
  vi.stubEnv("TKITCHEN_BOARD_OWNER_GITHUB_ID", "1");
  vi.stubEnv("TKITCHEN_BOARD_PUBLIC_URL", undefined);
  vi.stubEnv("TKITCHEN_JUDGE_MODEL", "test/fake");
  const log = vi.spyOn(console, "log");
  pi.run.mockReset().mockResolvedValue({ ok: false, reason: "no-decide", detail: "fake", sessionFile: null });
  const signalCount = process.listenerCount("SIGTERM");
  const stop = () => {
    if (process.listenerCount("SIGTERM") > signalCount) process.emit("SIGTERM");
  };
  const running = runCli(["board", "--host", "127.0.0.1", "--port", "0"]);
  void running.catch(() => {});
  return { world, lock, running, stop, log, async cleanup() {
    stop();
    await Promise.allSettled([running]);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    closeWorld(world);
  } };
}

it("A3 SIGTERM does not wait behind pending startup readiness", async () => {
  const entered = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<typeof ready>();
  pi.check.mockReset().mockImplementation(() => { entered.resolve(); return gate.promise; });
  const board = boot();
  try {
    await Promise.race([entered.promise, board.running.then((code) => { throw new Error(`board exited ${code} before check`); })]);
    const before = existsSync(board.lock);
    const start = performance.now();
    board.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const exit = await Promise.race([
      board.running,
      new Promise((resolve) => { timer = setTimeout(() => resolve("still waiting"), 5_000); }),
    ]).finally(() => clearTimeout(timer));
    const locked = existsSync(board.lock);
    console.log("A3", JSON.stringify({ checks: pi.check.mock.calls.length, runs: pi.run.mock.calls.length,
      before, exit, elapsedMs: Math.round(performance.now() - start), locked }));
    expect(before).toBe(true);
    expect({ exit, locked }).toEqual({ exit: 0, locked: false });
  } finally {
    // Release only for cleanup, after the bounded shutdown observation.
    gate.resolve(ready);
    console.log("A3 after manual readiness release", JSON.stringify({ exit: await board.running, locked: existsSync(board.lock) }));
    await board.cleanup();
  }
}, 15_000);

it.each(["label lookup", "publisher"])("A5 CLI delivery following Retry still notifies on a throwing %s", async (fault) => {
  pi.check.mockReset().mockResolvedValue(ready);
  const wake = vi.spyOn(Deliverer.prototype, "wake");
  const notify = vi.spyOn(JudgeRouter.prototype, "notify");
  const board = boot();
  try {
    await vi.waitFor(() => expect(printedBoardUrl(board.log.mock.calls)).toBe(true));
    const deliverer = wake.mock.contexts[0] as Deliverer;
    expect(deliverer).toBeInstanceOf(Deliverer);
    const { world } = board;
    const service = new ChatService({ store: world.chatStore, mailbox: world.chatStore, cards: world.cardStore,
      clock: world.clock, ids: new SystemIds(), onWaiterLetter: () => deliverer.wake() });
    const viewer = { user: { id: userIdFromGithub(1), githubId: 1, login: "alice" }, isOwner: true };
    // Seed a failed letter without waking the CLI deliverer before Retry.
    const id = "retry-letter-001";
    if (!isChatEntryId(id)) throw new Error("invalid fixture letter ID");
    const seed = world.chatStore.appendEntry({ id, cardId: world.cardId, orderSlip: "retry-seed",
      authorId: viewer.user.id, authorLogin: "alice", replyToId: null, text: "@waiter retry this",
      mentionsWaiter: true, createdAt: world.clock.now().toISOString() });
    world.chatStore.markFailed(seed.id);
    const triggerId = waiterPingId(world.cardId, seed.id);
    expect(world.kitchen.hasEvent(triggerId)).toBe(false);
    const faultHit = vi.fn(() => { throw new Error(fault); });
    const readLabel = SqliteChatStore.prototype.waiterLabel;
    const broadcast = InMemoryLiveHub.prototype.broadcast;
    const lookup = vi.spyOn(SqliteChatStore.prototype, "waiterLabel").mockImplementation(function (entryId) {
      if (fault === "label lookup" && this !== world.chatStore && entryId === seed.id) faultHit();
      return readLabel.call(this, entryId);
    });
    const publish = vi.spyOn(InMemoryLiveHub.prototype, "broadcast").mockImplementation(function (...args) {
      if (fault === "publisher" && args[1] === "waiter_status") faultHit();
      return broadcast.apply(this, args);
    });
    notify.mockClear();
    const outcome = service.retryWaiter(viewer, { cardId: world.cardId, entryId: seed.id });
    const committed = world.kitchen.hasEvent(triggerId);
    console.log("A5 CLI", JSON.stringify({ fault, hits: faultHit.mock.calls.length, outcome, committed,
      status: world.chatStore.waiterLabel(seed.id)?.status, notifyCalls: notify.mock.calls.length }));
    lookup.mockRestore(); publish.mockRestore();
    expect(outcome.ok).toBe(true);
    expect(committed).toBe(true);
    expect(faultHit).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledOnce();
  } finally {
    await board.cleanup();
  }
});
