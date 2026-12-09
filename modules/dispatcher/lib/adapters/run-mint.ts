import type { MintedRun } from "../contract.ts";
import { isRunId } from "../../../plans/index.ts";
import { randomBytes } from "node:crypto";

const RUN_ID_BYTES = 16;
const TOKEN_BYTES = 32;

function mintRandomRun(): MintedRun {
  const runId = randomBytes(RUN_ID_BYTES).toString("hex");
  if (!isRunId(runId)) {
    throw new Error("minted run id is malformed");
  }
  return { runId, token: randomBytes(TOKEN_BYTES).toString("hex") };
}

export { mintRandomRun };
