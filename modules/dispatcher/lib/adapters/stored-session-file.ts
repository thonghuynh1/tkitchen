import type { RunId } from "../../../plans/index.ts";
import { gunzip } from "node:zlib";
import { isRunId } from "../../../plans/index.ts";
import path from "node:path";
import { promisify } from "node:util";
import { writeFile } from "node:fs/promises";

const gunzipAsync = promisify(gunzip);

type StoredSessionReader = (runId: RunId) => Uint8Array | null;

async function writeStoredSessionFile(
  sessionDir: string,
  resumeFrom: string,
  readSession: StoredSessionReader | undefined,
): Promise<string | null> {
  if (!readSession || !isRunId(resumeFrom)) {
    return null;
  }
  const compressed = readSession(resumeFrom);
  if (compressed === null) {
    return null;
  }
  const filePath = path.join(sessionDir, `resume-${resumeFrom}.jsonl`);
  await writeFile(filePath, await gunzipAsync(compressed));
  return filePath;
}

export { writeStoredSessionFile };
export type { StoredSessionReader };
