const BUSY_ERRCODE = 5;

function isBusyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "errcode" in error && error.errcode === BUSY_ERRCODE;
}

export { isBusyError };
