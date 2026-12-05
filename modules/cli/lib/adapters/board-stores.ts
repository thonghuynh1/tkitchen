import { BackgroundScheduler, SystemClock } from "../../../platform/adapters.ts";
import { KitchenStore, isBusyError } from "../../../triggers/adapters.ts";

const JUDGE_STORE_BUSY_MS = 250;
const JUDGE_STORE_UPGRADE_BUSY_MS = 2000;

interface StopSignal {
  readonly stopped: Promise<void>;
  readonly isStopped: () => boolean;
}

interface Closable {
  readonly close: () => void;
}

function tryOpenJudgeStore(path: string): KitchenStore | null {
  try {
    return new KitchenStore(
      path,
      { busyTimeoutMs: JUDGE_STORE_BUSY_MS, retryBusy: false, upgradeBusyMs: JUDGE_STORE_UPGRADE_BUSY_MS },
      () => new SystemClock().now().toISOString(),
    );
  } catch (error) {
    if (isBusyError(error)) {
      return null;
    }
    throw error;
  }
}

async function openJudgeStore(path: string, stop: StopSignal): Promise<KitchenStore | null> {
  if (stop.isStopped()) {
    return null;
  }
  const opened = tryOpenJudgeStore(path);
  if (opened !== null) {
    return opened;
  }
  await Promise.race([new BackgroundScheduler().sleep(JUDGE_STORE_BUSY_MS), stop.stopped]);
  return openJudgeStore(path, stop);
}

function isClosable(value: unknown): value is Closable {
  return typeof value === "object" && value !== null && "close" in value && typeof value.close === "function";
}

function closeStores(stores: readonly unknown[]): void {
  for (const store of stores.filter((candidate) => isClosable(candidate))) {
    store.close();
  }
}

export { closeStores, openJudgeStore };
