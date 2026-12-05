interface VirtualClock {
  readonly now: () => number;
  readonly advance: (ms: number) => void;
  readonly set: (ms: number) => void;
}

function createVirtualClock(initialMs: number): VirtualClock {
  let time = initialMs;
  return {
    advance: (ms): void => {
      time += ms;
    },
    now: () => time,
    set: (ms): void => {
      time = ms;
    },
  };
}

export type { VirtualClock };
export { createVirtualClock };
