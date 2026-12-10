import type { GuideRole } from "../../judge/index.ts";

export interface TkRequest {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly method: "GET" | "POST";
  readonly path: string;
}

export type Command =
  | { kind: "help" }
  | { kind: "guide"; role: GuideRole }
  | { kind: "serve" }
  | { kind: "board"; port: number; host: string; publicUrl: string | undefined }
  | { kind: "round"; onlyRepo: string | undefined }
  | { kind: "notices"; json: boolean; history: boolean }
  | { kind: "export"; after: string | undefined }
  | { kind: "tk"; request: TkRequest };

export type ParsedCommand =
  | { ok: true; command: Command }
  | { ok: false; complaint: string | null; showUsage: boolean };
