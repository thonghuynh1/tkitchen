import type { JudgeSessionLike } from "./judge-turn.ts";
import { ProcessCrash } from "../../../platform/index.ts";

type LateCrash = (crash: Readonly<ProcessCrash>) => void;

type OpenSignal = Readonly<Pick<AbortSignal, "aborted" | "addEventListener" | "removeEventListener">>;

type Opened =
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "open"; readonly session: JudgeSessionLike }
  | { readonly kind: "abandoned" };

class OpenRace {
  public readonly aborts = Promise.withResolvers<null>();
  private readonly onLateCrash: LateCrash;
  private readonly listener = (): void => {
    this.abort();
  };
  private aborted = false;
  private claimed = false;

  public constructor(onLateCrash: LateCrash) {
    this.onLateCrash = onLateCrash;
  }

  public watch(signal: OpenSignal): () => void {
    if (signal.aborted) {
      this.listener();
    } else {
      signal.addEventListener("abort", this.listener, { once: true });
    }
    return (): void => {
      signal.removeEventListener("abort", this.listener);
    };
  }

  private abort(): void {
    this.aborted = !this.claimed;
    this.aborts.resolve(null);
  }

  public async settle(opening: Promise<JudgeSessionLike>): Promise<Opened> {
    try {
      return this.claim(await opening);
    } catch (error) {
      return this.fail(error);
    }
  }

  private claim(session: JudgeSessionLike): Opened {
    if (this.aborted) {
      this.disposeLate(session);
      return { kind: "abandoned" };
    }
    this.claimed = true;
    return { kind: "open", session };
  }

  private fail(error: unknown): Opened {
    if (this.aborted && error instanceof ProcessCrash) {
      this.onLateCrash(error);
    }
    return { error, kind: "failed" };
  }

  private disposeLate(session: JudgeSessionLike): void {
    try {
      session.dispose();
    } catch (error) {
      if (error instanceof ProcessCrash) {
        this.onLateCrash(error);
      }
    }
  }
}

function unwrap(opened: Opened): JudgeSessionLike | null {
  if (opened.kind === "failed") {
    throw opened.error;
  }
  if (opened.kind === "abandoned") {
    return null;
  }
  return opened.session;
}

async function openUnlessAborted(
  opening: Promise<JudgeSessionLike>,
  signal: OpenSignal,
  onLateCrash: LateCrash,
): Promise<JudgeSessionLike | null> {
  const race = new OpenRace(onLateCrash);
  const stopWatching = race.watch(signal);
  const settled = race.settle(opening);
  try {
    const first = await Promise.race([settled, race.aborts.promise]);
    if (first === null) {
      return null;
    }
    return unwrap(first);
  } finally {
    stopWatching();
  }
}

export { openUnlessAborted };
