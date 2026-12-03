import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

// Run from the worktree root after installing the pinned TypeScript toolchain.
const diagnostics = ["tsconfig.json", "src/tsconfig.json"].map((project) => {
  const run = spawnSync(`pnpm exec tsc -p ${project} --pretty false --incremental false`, {
    shell: true,
    encoding: "utf8",
  });
  if (run.status !== 0 && !run.stdout.includes("error TS")) throw new Error(run.stderr || run.stdout);
  return run.stdout;
});
const files = new Map<string, Map<string, number>>();
for (const report of diagnostics) {
  for (const [, file, line, column, code] of report.matchAll(/^(.*?)\((\d+),(\d+)\): error TS(1294|4111):/gm)) {
    if (!file || !line || !column || !code) continue;
    const text = readFileSync(file, "utf8");
    const offset = text.split("\n").slice(0, Number(line) - 1).reduce((sum, row) => sum + row.length + 1, 0);
    const positions = files.get(file) ?? new Map<string, number>();
    positions.set(`${code}:${offset + Number(column) - 1}`, offset + Number(column) - 1);
    files.set(file, positions);
  }
}

interface Edit { readonly start: number; readonly end: number; readonly replacement: string }
for (const [file, positions] of files) {
  const text = readFileSync(file, "utf8");
  const edits: Edit[] = [];
  const constructors = new Map<number, { fields: string[]; assignments: string[] }>();
  for (const [key, start] of [...positions].sort((left, right) => left[1] - right[1])) {
    if (key.startsWith("4111:")) {
      const name = /^[$\w]+/.exec(text.slice(start))?.[0];
      if (!name || text[start - 1] !== ".") throw new Error(`Unsupported TS4111 at ${file}:${start}`);
      const optional = text[start - 2] === "?";
      edits.push({ start: optional ? start : start - 1, end: start + name.length, replacement: `[${JSON.stringify(name)}]` });
      continue;
    }
    const constructor = text.lastIndexOf("constructor(", start);
    const bodyMatch = /\)\s*\{/.exec(text.slice(start));
    // Types with nested delimiters are handled only when the whole property can be identified.
    const named = /^((?:(?:private|protected|public|readonly) +)+)([$\w]+)(\?)?/.exec(text.slice(start));
    if (constructor < 0 || !bodyMatch || !named?.[1] || !named[2]) throw new Error(`Unsupported TS1294 at ${file}:${start}`);
    const [, modifiers, name, optional] = named;
    const body = start + bodyMatch.index + bodyMatch[0].length;
    const tail = text.slice(start + named[0].length, body - bodyMatch[0].length);
    const line = tail.split(/\r?\n/u)[0] ?? "";
    const type = line.startsWith(":") ? line.slice(1).split(/(?<![\w])=(?!>)/u)[0]?.trim().replace(/,$/u, "") : undefined;
    const inferred = /^(?:\s*=\s*)(\d+)\s*,?\s*$/u.test(line) ? "number" : undefined;
    if (!(type ?? inferred)) throw new Error(`Unsupported field type at ${file}:${start}`);
    const group = constructors.get(constructor) ?? { fields: [], assignments: [] };
    group.fields.push(`${modifiers}${name}: ${optional ? `(${type ?? inferred}) | undefined` : (type ?? inferred)};`);
    group.assignments.push(`this.${name} = ${name};`);
    constructors.set(constructor, group);
    edits.push({ start, end: start + modifiers.length, replacement: "" });
  }
  for (const [start, { fields, assignments }] of constructors) {
    const bodyMatch = /\)\s*\{/.exec(text.slice(start));
    if (!bodyMatch) throw new Error(`Missing constructor body in ${file}`);
    const body = start + bodyMatch.index + bodyMatch[0].length;
    const close = text[body] === "}" ? "\n  " : "";
    edits.push({ start, end: start, replacement: `${fields.join("\n  ")}\n\n  ` });
    edits.push({ start: body, end: body, replacement: `\n    ${assignments.join("\n    ")}${close}` });
  }
  let updated = text;
  for (const { start, end, replacement } of edits.sort((left, right) => right.start - left.start)) {
    updated = updated.slice(0, start) + replacement + updated.slice(end);
  }
  writeFileSync(file, updated);
}
