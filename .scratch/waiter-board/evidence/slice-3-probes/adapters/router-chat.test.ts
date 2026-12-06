import { expect, it, vi } from "vitest";
import { ChatService, isChatEntryId } from "../../../../../modules/chat/index.ts";
import { userIdFromGithub } from "../../../../../modules/identities/index.ts";
import { makeWorld, postPing, closeWorld, T0 } from "../../../../../modules/judge/tests/router-world.ts";
import { ProcessCrash } from "../../../../../modules/platform/index.ts";

it("A4 propagates a synchronous deadline-scheduling crash without running the judge", async () => {
  const world = makeWorld();
  const crash = new ProcessCrash("deadline sleep");
  const sleep = vi.fn((ms: number) => {
    if (ms === 300_000) throw crash;
    return world.clock.sleep(ms);
  });
  const router = world.makeRouter({ scheduler: { sleep } });
  try {
    postPing(world, "@waiter deadline crash");
    const catchCrash = (error: unknown) => error;
    const start = await router.start().catch(catchCrash);
    const idle = await router.idle().catch(catchCrash);
    console.log("A4 deadline", JSON.stringify({ sleeps: sleep.mock.calls, runnerStarts: world.runner.calls.length,
      start: String(start), idle: String(idle), unchanged: start === crash || idle === crash }));
    expect(sleep).toHaveBeenCalledWith(300_000);
    // idle() is the router's existing asynchronous crash-observation seam.
    expect(start ?? idle).toBe(crash);
    expect(world.runner.calls).toHaveLength(0);
  } finally {
    await router.stop();
    closeWorld(world);
  }
});

it.each(["publisher", "label lookup"])("A5 delivery Retry still wakes on a throwing %s", (fault) => {
  const world = makeWorld();
  try {
    const entryId = postPing(world, "@waiter retry me");
    world.chatStore.markFailed(entryId);
    const wake = vi.fn();
    const crash = new Error(fault);
    const publish = vi.fn(() => { throw crash; });
    const readLabel = world.chatStore.waiterLabel.bind(world.chatStore);
    const lookup = fault === "label lookup" ? vi.spyOn(world.chatStore, "waiterLabel")
      .mockImplementationOnce(() => { throw crash; }) : undefined;
    const service = new ChatService({ store: world.chatStore, mailbox: world.chatStore,
      cards: world.cardStore, clock: world.clock, ids: { next: () => "unused" }, onWaiterLetter: wake });
    const viewer = { user: { id: userIdFromGithub(1), githubId: 1, login: "alice" }, isOwner: true };
    let caught: unknown;
    try { service.retryWaiter(viewer, { cardId: world.cardId, entryId }, publish); }
    catch (error) { caught = error; }
    const status = readLabel(entryId)?.status;
    console.log("A5 Retry", JSON.stringify({ fault, sameError: caught === crash, status,
      publisherCalls: publish.mock.calls.length, lookupCalls: lookup?.mock.calls.length, wakeCalls: wake.mock.calls.length }));
    expect(status).toBe("sending");
    expect(lookup ?? publish).toHaveBeenCalledOnce();
    expect(wake).toHaveBeenCalledOnce();
  } finally {
    closeWorld(world);
  }
});

it("A6 a flattened escalation starts with the ping author's mention and still tags the owner", async () => {
  const world = makeWorld("alice");
  try {
    const root = "thread-root-001";
    if (!isChatEntryId(root)) throw new Error("invalid fixture root ID");
    world.chatStore.appendEntry({ id: root, cardId: world.cardId, orderSlip: "root", authorId: userIdFromGithub(1),
      authorLogin: "alice", text: "Root message", replyToId: null, mentionsWaiter: false, createdAt: T0 });
    const child = postPing(world, "@waiter in the thread", root);
    world.runner.escalate = true;
    await world.router.start();
    await world.router.idle();
    const entries = world.chatStore.listEntriesAfter(world.cardId, 0);
    const nested = entries.find((e) => e.id === child);
    const replies = entries.filter((e) => e.authorId === "waiter");
    const flattened = replies.find((e) => e.replyToId === root);
    console.log("A6", JSON.stringify({ root, child: nested?.id, childParent: nested?.replyToId,
      childAuthor: nested?.authorLogin, label: world.chatStore.waiterLabel(child)?.status,
      replies: replies.map(({ replyToId, text }) => ({ replyToId, text })) }));
    expect(nested?.replyToId).toBe(root);
    expect(replies).toHaveLength(1);
    expect(flattened?.text).toContain("@alice");
    expect(flattened?.text).toMatch(/^@bob /);
  } finally {
    await world.router.stop();
    closeWorld(world);
  }
});
