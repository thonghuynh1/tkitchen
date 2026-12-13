type ClassInput = string | false | null | undefined;

function cn(...inputs: readonly ClassInput[]): string {
  return inputs.filter((value): value is string => typeof value === "string" && value !== "").join(" ");
}

export { cn };
