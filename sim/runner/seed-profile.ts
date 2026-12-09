const { env } = process.getBuiltinModule("node:process");

const DEEP_PROFILE = "deep";

function profileSeedCount(fast: number, deep: number): number {
  if (env["HEGEL_DEFAULT_PROFILE"] === DEEP_PROFILE) {
    return deep;
  }
  return fast;
}

export { profileSeedCount };
