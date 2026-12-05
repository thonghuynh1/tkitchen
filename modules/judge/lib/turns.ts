const NO_TURNS = 0;
const ONE_TURN = 1;

async function yieldTurns(turns: number): Promise<void> {
  if (turns <= NO_TURNS) {
    return;
  }
  await Promise.resolve();
  await yieldTurns(turns - ONE_TURN);
}

export { yieldTurns };
