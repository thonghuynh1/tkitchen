interface DecisionRow<Key extends string, Outcome> {
  readonly key: Key;
  readonly outcome: Outcome;
}

interface DecisionTable<Key extends string, Outcome> {
  readonly entries: () => readonly DecisionRow<Key, Outcome>[];
  readonly keys: () => readonly Key[];
  readonly lookup: (key: Key) => Outcome;
  readonly missingCoverage: (observed: ReadonlySet<Key>) => readonly Key[];
}

function defineDecisionTable<Key extends string, Outcome>(
  keys: readonly Key[],
  rows: Readonly<Record<Key, Outcome>>,
): DecisionTable<Key, Outcome> {
  return {
    entries: () => keys.map((key) => ({ key, outcome: rows[key] })),
    keys: () => [...keys],
    lookup: (key: Key) => rows[key],
    missingCoverage: (observed: ReadonlySet<Key>) => keys.filter((key) => !observed.has(key)),
  };
}

export type { DecisionRow, DecisionTable };
export { defineDecisionTable };
