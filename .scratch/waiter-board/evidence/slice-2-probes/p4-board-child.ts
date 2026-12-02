import { runCli } from "../../../../modules/cli/adapters.ts";

// Windows child.kill(SIGINT) terminates forcibly; deliver the same event to runCli instead.
const shutdown = (message: unknown): void => {
  if (message !== "shutdown") return;
  process.off("message", shutdown);
  process.disconnect?.();
  process.emit("SIGINT");
};
if (process.platform === "win32") process.on("message", shutdown);
process.exitCode = await runCli(["board", "--port", "0"]);
console.log("runCli shutdown complete");
