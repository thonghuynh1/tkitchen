export declare function withProviderExtHome<Outcome>(
  run: (info: Readonly<{ readonly dir: string; readonly extPath: string }>) => Promise<Outcome>,
): Promise<Outcome>;
