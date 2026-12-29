export function removeWithoutRetries(
  rmSync: (target: string, options: Readonly<{ force: boolean; recursive: boolean }>) => void,
  target: string,
): void {
  rmSync(target, { force: true, recursive: true });
}
