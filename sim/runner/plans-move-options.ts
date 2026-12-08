import type { RunTokenInput } from "../../modules/plans/index.ts";
import { ZERO } from "./plans-fixture.ts";

interface MoveSeedOptions {
  readonly afterRawClose: () => number;
  readonly beforeOp: (opIndex: number) => number;
  readonly shapeToken: (input: RunTokenInput) => RunTokenInput;
}

interface SeedPaths {
  readonly dbPath: string;
  readonly dir: string;
}

const DEFAULT_OPTIONS: MoveSeedOptions = {
  afterRawClose: () => ZERO,
  beforeOp: (opIndex) => opIndex,
  shapeToken: (input) => input,
};

export { DEFAULT_OPTIONS };
export type { MoveSeedOptions, SeedPaths };
