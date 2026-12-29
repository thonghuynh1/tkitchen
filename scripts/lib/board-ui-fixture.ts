import { InMemoryLiveHub } from "../../modules/live/index.ts";
import { createSeededBoardDeps } from "./board-ui-auth.ts";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeTempDir } from "../temp-dir.ts";
import { startBoardServer } from "../../modules/board-http/adapters.ts";

const EPHEMERAL_PORT = 0;

interface EphemeralBoard {
  readonly close: () => Promise<void>;
  readonly sessionToken: string;
  readonly url: string;
}

async function startDisposableBoard(webRoot: string): Promise<EphemeralBoard> {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "tk-ui-prop-"));
  const deps = createSeededBoardDeps(path.join(tmpDir, "board.db"));
  const server = await startBoardServer({
    cards: deps.cards,
    chat: deps.chat,
    host: "127.0.0.1",
    identities: deps.identities,
    live: new InMemoryLiveHub(),
    port: EPHEMERAL_PORT,
    webRoot,
  });
  return {
    close: async (): Promise<void> => {
      await server.close();
      deps.closeStores();
      removeTempDir(tmpDir);
    },
    sessionToken: deps.sessionToken,
    url: `${server.url}/`,
  };
}

export { startDisposableBoard };
