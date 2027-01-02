export interface CliOutput {
  stdout: string;
  stderr: string;
  code: number;
}

export interface BehavioralControl {
  readonly command: readonly string[];
  readonly expectFailure: string | readonly string[] | null;
  readonly file: string;
  readonly name: string;
  readonly next: string;
  readonly old: string;
}
