import type { RunTokenInput } from "../../modules/plans/index.ts";

interface MoveSeedOptions {
  readonly beforeOp: (opIndex: number) => number;
  readonly shapeToken: (input: RunTokenInput) => RunTokenInput;
}

interface SeedPaths {
  readonly dbPath: string;
  readonly dir: string;
}

const DEFAULT_OPTIONS: MoveSeedOptions = {
  beforeOp: (opIndex) => opIndex,
  shapeToken: (input) => input,
};

export { DEFAULT_OPTIONS };
export type { MoveSeedOptions, SeedPaths };
