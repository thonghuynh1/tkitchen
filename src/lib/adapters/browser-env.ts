export function newId(): string {
  return crypto.randomUUID();
}

export function after(ms: number, run: () => void): () => void {
  const timer = window.setTimeout(run, ms);
  return () => {
    window.clearTimeout(timer);
  };
}

export function every(ms: number, run: () => void): () => void {
  const timer = window.setInterval(run, ms);
  return () => {
    window.clearInterval(timer);
  };
}
