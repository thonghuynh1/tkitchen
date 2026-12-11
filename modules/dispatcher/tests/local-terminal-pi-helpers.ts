import type { DetachedStart } from "../adapters.ts";
import { LocalTerminalPiLauncher } from "../adapters.ts";
import { ONE } from "./ids.ts";
import { specOf } from "./spec-of.ts";

const PID = 4242;

interface StartRecorder {
  readonly startDetached: (start: DetachedStart) => Promise<number>;
  readonly starts: readonly DetachedStart[];
}

function createStartRecorder(): StartRecorder {
  const starts: DetachedStart[] = [];
  return {
    startDetached: async (start): Promise<number> => {
      starts.push(start);
      return PID;
    },
    starts,
  };
}

function scriptOf(args: readonly string[]): string {
  return String(args[args.length - ONE]);
}

function atomicObservationScript(outFile: string): string {
  const tmp = `${outFile}.tmp`.replaceAll("'", "''");
  const dst = outFile.replaceAll("'", "''");
  return `@{ in = [Console]::IsInputRedirected; out = [Console]::IsOutputRedirected; args = @($args); plan = $env:TK_PLAN_ID; token = $env:TK_RUN_TOKEN; url = $env:TK_URL; work = $env:WORK_ID } | ConvertTo-Json -Compress | Set-Content -LiteralPath '${tmp}'; Move-Item -LiteralPath '${tmp}' -Destination '${dst}' -Force\n`;
}

async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function firstStartScript(starts: readonly DetachedStart[]): string {
  const [first] = starts;
  if (!first) {
    throw new Error("expected a detached start");
  }
  return scriptOf(first.args);
}

function firstStartEnv(starts: readonly DetachedStart[]): Readonly<Record<string, string | undefined>> {
  const [first] = starts;
  if (!first) {
    throw new Error("expected a detached start");
  }
  return first.env;
}

function pathEntryOf(launchEnv: Readonly<Record<string, string | undefined>>): string {
  for (const [key, value] of Object.entries(launchEnv)) {
    if (key.toLowerCase() === "path" && typeof value === "string") {
      return value;
    }
  }
  return "";
}

function sessionReaderFor(expectedKey: string, bytes: Readonly<Uint8Array>): (key: string) => Uint8Array | null {
  return (key: string): Uint8Array | null => {
    if (key === expectedKey) {
      return new Uint8Array(bytes);
    }
    return null;
  };
}

function missingSessionReader(): null {
  return null;
}

async function captureLaunchedEnv(root: string): Promise<Readonly<Record<string, string | undefined>>> {
  const starts: DetachedStart[] = [];
  const launcher = new LocalTerminalPiLauncher({
    sessionRoot: root,
    startDetached: async (start): Promise<number> => {
      starts.push(start);
      return PID;
    },
  });
  await launcher.startRun(specOf());
  return firstStartEnv(starts);
}

export {
  atomicObservationScript,
  captureLaunchedEnv,
  createStartRecorder,
  firstStartEnv,
  firstStartScript,
  gzipText,
  missingSessionReader,
  pathEntryOf,
  scriptOf,
  sessionReaderFor,
};
