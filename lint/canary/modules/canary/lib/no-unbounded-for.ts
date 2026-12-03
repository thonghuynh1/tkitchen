export function repeat(work: () => void): never {
  for (;;) {
    work();
  }
}
