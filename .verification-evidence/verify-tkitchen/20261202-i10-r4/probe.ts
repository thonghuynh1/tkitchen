// Real-lock timing probe for issue 10 repair: board inbox with busyTimeoutMs 0 (run.ts wiring),
// continuous WAL write lock, expect failed at ~15s, then Retry delivers once.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = "file:///C:/GitRepos/worktrees/tkitchen/feature--waiter-slice-2/";
const { SqliteCardStore } = await import(root + "modules/cards/adapters.ts");
const { SqliteChatStore } = await import(root + "modules/chat/adapters.ts");
const { KitchenStore } = await import(root + "modules/triggers/adapters.ts");
const { SystemClock, SystemScheduler } = await import(root + "modules/platform/adapters.ts");
const { Deliverer } = await import(root + "modules/waiter/index.ts");
const { userIdFromGithub } = await import(root + "modules/identities/index.ts");

const dir = mkdtempSync(join(tmpdir(), "i10-r4-probe-"));
const boardPath = join(dir, "board.db");
const kitchenPath = join(dir, "kitchen.db");
const cards = new SqliteCardStore(boardPath);
const chat = new SqliteChatStore(boardPath);
const kitchen = new KitchenStore(kitchenPath, { busyTimeoutMs: 0 });
const started = Date.now();
const elapsed = () => Date.now() - started;
try {
  cards.createCard({
    id: "card-probe-0001",
    title: "Probe",
    column: "todo",
    ownerId: userIdFromGithub(1),
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
  });
  const entry = chat.appendEntry({
    orderSlip: "probe-slip-1",
    id: "entry-probe-0001",
    cardId: "card-probe-0001",
    replyToId: null,
    authorId: userIdFromGithub(1),
    authorLogin: "owner",
    text: "@waiter probe",
    mentionsWaiter: true,
    createdAt: new Date().toISOString(),
  });
  const locker = new DatabaseSync(kitchenPath);
  locker.exec("BEGIN IMMEDIATE");
  const deliverer = new Deliverer({
    mailbox: chat,
    inbox: {
      insertTrigger: (trigger) => kitchen.insertEvent(trigger),
      hasTrigger: (key) => kitchen.hasEvent(key),
    },
    clock: new SystemClock(),
    scheduler: new SystemScheduler(),
    machine: "probe",
  });
  deliverer.wake();
  const read = new DatabaseSync(boardPath, { readOnly: true });
  let status = "";
  let attempts = 0;
  while (elapsed() < 25000) {
    const row = read.prepare("SELECT status, attempts FROM waiter_delivery WHERE entry_id = ?").get(entry.id);
    status = String(row?.["status"]);
    attempts = Number(row?.["attempts"]);
    if (status === "failed") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const failedAtMs = elapsed();
  console.log(`letter status=${status} attempts=${attempts} failedAtMs=${failedAtMs} triggersWhileLocked=${kitchen.listTriggers({ source: "board" }).length}`);
  locker.exec("ROLLBACK");
  locker.close();
  read.close();
  const outcome = chat.requeue(entry.id, new Date());
  console.log(`requeue=${outcome}`);
  deliverer.wake();
  const row2status = chat.dueLetters(new Date(Date.now() + 60000)).length;
  console.log(`afterRetry triggers=${kitchen.listTriggers({ source: "board" }).length} duePending=${row2status}`);
  if (status !== "failed" || failedAtMs > 20000 || kitchen.listTriggers({ source: "board" }).length !== 1) {
    console.log("PROBE FAIL");
    process.exitCode = 1;
  } else {
    console.log("PROBE PASS");
  }
} finally {
  kitchen.close();
  chat.close();
  cards.close();
  rmSync(dir, { recursive: true, force: true });
}
