import { planning, running } from "./plans.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_STATES = 400000;

function currentPlan(state) {
  const plans = state.plans;
  if (!Array.isArray(plans) || plans.length === 0) return null;
  const last = plans[plans.length - 1];
  if (last.status === "closed" || last.status === "skipped") return null;
  return last;
}

function enumerate(model) {
  const seen = new Set();
  const projections = new Map();
  const queue = [model.init()];
  seen.add(JSON.stringify(queue[0]));
  for (let head = 0; head < queue.length && seen.size <= MAX_STATES; head += 1) {
    const state = queue[head];
    const plan = currentPlan(state);
    if (plan !== null) {
      projections.set(JSON.stringify(plan), plan);
    }
    for (const action of Object.values(model.actions)) {
      if (!action.guard(state)) continue;
      const next = action.step(state);
      const key = JSON.stringify(next);
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(next);
      }
    }
  }
  return projections;
}

const all = new Map();
for (const model of [planning, running]) {
  for (const [key, plan] of enumerate(model)) {
    all.set(key, plan);
  }
}
const sorted = [...all.values()].toSorted((left, right) => {
  const a = JSON.stringify(left);
  const b = JSON.stringify(right);
  return a < b ? -1 : a > b ? 1 : 0;
});
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "modules", "plans", "tests", "fixtures", "model-states.json");
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(sorted) + "\n", "utf8");
process.stdout.write(`plans-states: ${sorted.length} projections -> ${out}\n`);
