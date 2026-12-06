import type { Part, World } from "./plans-trace-moves.ts";
import { SeededRandom } from "../world/rng.ts";
import type { TraceStep } from "./plans-trace-world.ts";
import { TraceWorld } from "./plans-trace-world.ts";
import { movesFor } from "./plans-trace-moves.ts";

const { writeFileSync: writeFile } = process.getBuiltinModule("node:fs");
const ZERO = 0;
const ONE = 1;
const WALK_STEPS = 120;
const ENDING_RATE = 0.01;
const WARM_UP_DRAWS = 16;

function warmRandom(seed: number): SeededRandom {
  const rng = new SeededRandom(seed);
  for (let warm = ZERO; warm < WARM_UP_DRAWS; warm += ONE) {
    rng.next();
  }
  return rng;
}
function walk(world: World & Readonly<Pick<TraceWorld, "emit" | "plan">>, part: Part, seed: number): void {
  const rng = warmRandom(seed);
  world.emit(null);
  for (let step = ZERO; step < WALK_STEPS; step += ONE) {
    const moves = movesFor(world, world.plan(), { ending: rng.next() < ENDING_RATE, part });
    const move = moves[rng.nextInt(moves.length)];
    if (!move) {
      break;
    }
    move.run();
    world.emit(move.name);
  }
}
function planningTrace(seed: number): TraceStep[] {
  const world = new TraceWorld(ZERO);
  try {
    walk(world, "draft", seed);
    return world.trace;
  } finally {
    world.close();
  }
}
function runningTrace(seed: number): TraceStep[] {
  const world = new TraceWorld(ONE);
  try {
    world.seed();
    walk(world, "run", seed);
    return world.trace;
  } finally {
    world.close();
  }
}
function writeRunningTrace(file: string, seed: number): void {
  writeFile(
    file,
    `${runningTrace(seed)
      .map((step) => JSON.stringify(step))
      .join("\n")}\n`,
  );
}
export { planningTrace, writeRunningTrace };
