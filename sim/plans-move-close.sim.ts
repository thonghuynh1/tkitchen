import { closeE2eStores, openE2eStores } from "./runner/plans-move-e2e-board.ts";
import { expect, it, vi } from "vitest";
import type { StoreBundle } from "./runner/plans-move-e2e-board.ts";

const fsPromises = process.getBuiltinModule("node:fs/promises");
const osBuiltin = process.getBuiltinModule("node:os");
const paths = process.getBuiltinModule("node:path");

const AT = "2026-12-08T00:00:00.000Z";
const NO_STEP = 0;
const ONE = 1;
const STORE_COUNT = 5;
const RM_RETRIES = 5;
const RM_DELAY_MS = 50;
const FAILURE = "injected SQLite close failure";

function spyOnCloses(stores: StoreBundle): readonly { readonly mock: { readonly calls: readonly unknown[] } }[] {
  const failing = vi.spyOn(stores.plans(), "close").mockImplementationOnce(() => {
    throw new Error(FAILURE);
  });
  return [
    failing,
    vi.spyOn(stores.kitchen(), "close"),
    vi.spyOn(stores.chatStore(), "close"),
    vi.spyOn(stores.cardStore(), "close"),
    vi.spyOn(stores.identities(), "close"),
  ];
}

function closeAndCollect(stores: StoreBundle): unknown {
  try {
    closeE2eStores(stores);
  } catch (error) {
    return error;
  }
  return null;
}

function countAttempted(spies: readonly { readonly mock: { readonly calls: readonly unknown[] } }[]): number {
  let attempts = NO_STEP;
  for (const spy of spies) {
    attempts += Math.min(spy.mock.calls.length, ONE);
  }
  return attempts;
}

function openIn(dir: string): StoreBundle {
  return openE2eStores(
    { boardPath: paths.join(dir, "board.db"), kitchenPath: paths.join(dir, "kitchen.db") },
    { currentClockStep: (): number => NO_STEP, nextIso: (): string => AT },
  );
}

async function attemptsAndFailure(): Promise<{ readonly attempts: number; readonly thrown: unknown }> {
  const dir = await fsPromises.mkdtemp(paths.join(osBuiltin.tmpdir(), "tkitchen-close-check-"));
  const stores = openIn(dir);
  const spies = spyOnCloses(stores);
  const thrown = closeAndCollect(stores);
  vi.restoreAllMocks();
  stores.plans().close();
  await fsPromises.rm(dir, { force: true, maxRetries: RM_RETRIES, recursive: true, retryDelay: RM_DELAY_MS });
  return { attempts: countAttempted(spies), thrown };
}

it("attempts every store close and surfaces a failed one", { timeout: 60_000 }, async () => {
  expect.hasAssertions();
  const outcome = await attemptsAndFailure();
  expect(outcome.attempts).toBe(STORE_COUNT);
  expect(outcome.thrown).toBeInstanceOf(AggregateError);
  expect(outcome.thrown).toMatchObject({ errors: [new Error(FAILURE)] });
});
