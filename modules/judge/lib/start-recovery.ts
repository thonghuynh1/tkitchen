import { ProcessCrash } from "../../platform/index.ts";

const BUSY_ERRCODE = 5;

interface StartRecovery {
  readonly isCurrent: () => boolean;
  readonly onRecovered: () => void;
  readonly recover: () => void;
  readonly retryLater: (task: () => boolean) => Promise<void>;
}

type Attempt = { readonly kind: "busy" | "done" } | { readonly error: Error; readonly kind: "failed" };

function isBusyCode(error: object): boolean {
  if ("errcode" in error && error.errcode === BUSY_ERRCODE) {
    return true;
  }
  return "code" in error && error.code === "SQLITE_BUSY";
}

function saysBusy(error: unknown): boolean {
  return (
    error instanceof Error && (error.message.includes("SQLITE_BUSY") || error.message.includes("database is locked"))
  );
}

function isBusyError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && isBusyCode(error)) {
    return true;
  }
  return saysBusy(error);
}

function asFailure(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error("store recovery failed");
}

function attemptRecovery(recover: () => void): Attempt {
  try {
    recover();
    return { kind: "done" };
  } catch (error) {
    if (error instanceof ProcessCrash || !isBusyError(error)) {
      return { error: asFailure(error), kind: "failed" };
    }
    return { kind: "busy" };
  }
}

async function recoverStore(recovery: StartRecovery): Promise<"recovered" | "superseded"> {
  const latest = { attempt: attemptRecovery(recovery.recover) };
  if (latest.attempt.kind === "busy") {
    await recovery.retryLater((): boolean => {
      latest.attempt = attemptRecovery(recovery.recover);
      return latest.attempt.kind !== "busy";
    });
    if (!recovery.isCurrent()) {
      return "superseded";
    }
  }
  if (latest.attempt.kind === "failed") {
    throw latest.attempt.error;
  }
  recovery.onRecovered();
  return "recovered";
}

export { recoverStore };
