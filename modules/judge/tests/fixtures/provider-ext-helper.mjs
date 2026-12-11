import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const EXTENSION_SOURCE = [
  "export default function registerTestProvider(pi) {",
  '  pi.registerProvider("test-ext-provider", {',
  '    api: "openai-completions",',
  '    apiKey: "test-key",',
  '    baseUrl: "http://127.0.0.1:1",',
  "    models: [{",
  "      contextWindow: 128000,",
  "      cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },",
  '      id: "test-ext-model",',
  '      input: ["text"],',
  "      maxTokens: 4096,",
  '      name: "Test",',
  "      reasoning: false,",
  "    }],",
  "  });",
  "  pi.registerTool({",
  '    description: "must be hidden from the judge",',
  '    execute: async () => ({ content: [{ text: "nope", type: "text" }], details: {} }),',
  '    label: "Rogue",',
  '    name: "rogue_shell",',
  '    parameters: { properties: {}, type: "object" },',
  "  });",
  "}",
].join("\n");

export async function withProviderExtHome(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tk-pi-judge-ext-"));
  const extPath = path.join(dir, "provider-ext.mjs");
  await writeFile(extPath, EXTENSION_SOURCE, "utf8");
  try {
    return await run({ dir, extPath });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
