type UiSnapshot = Readonly<Record<string, unknown>>;

interface UiCookie {
  readonly name: string;
  readonly value: string;
}

interface UiClickable {
  readonly href: string;
  readonly kind: "button" | "input" | "select";
  readonly optionsCount: number;
  readonly posX: number;
  readonly posY: number;
  readonly tag: string;
  readonly text: string;
}

interface UiScrollable {
  readonly axisX: "can-scroll" | "fixed";
  readonly axisY: "can-scroll" | "fixed";
  readonly posX: number;
  readonly posY: number;
}

interface UiDiscovery {
  readonly breakpoints: readonly number[];
  readonly clickables: readonly UiClickable[];
  readonly scrollables: readonly UiScrollable[];
}

interface UiAction {
  readonly label: string;
  readonly type: "Click" | "Initial" | "Reload" | "Scroll" | "Select" | "SetViewport" | "Type" | "Wait";
}

interface UiViolation {
  readonly detail: string;
  readonly property: string;
}

interface UiPropRule {
  readonly check: (snap: UiSnapshot) => boolean;
  readonly describe?: (snap: UiSnapshot) => string;
  readonly kind: "always" | "eventually";
  readonly name: string;
  readonly when?: (snap: UiSnapshot) => boolean;
  readonly withinMs?: number;
}

interface UiPropSpec {
  readonly extractScript: string;
  readonly properties: readonly UiPropRule[];
  readonly skipClick?: (item: UiClickable) => boolean;
}

interface UiPropStat {
  readonly failed: number;
  readonly kind: "always" | "default" | "eventually";
  readonly name: string;
  readonly satisfied: number;
  readonly triggered: number;
}

interface UiStepRecord {
  readonly action: UiAction;
  readonly elapsedMs: number;
  readonly index: number;
  readonly screenshot: string | null;
  readonly snap: UiSnapshot;
  readonly viewport: string;
  readonly violations: readonly UiViolation[];
}

interface UiProofReport {
  readonly browser: string;
  readonly elapsedMs: number;
  readonly platform: string;
  readonly properties: readonly UiPropStat[];
  readonly seed: number;
  readonly statesPerSec: number;
  readonly steps: readonly UiStepRecord[];
  readonly totalStates: number;
  readonly url: string;
  readonly viewports: readonly string[];
  readonly violationsCount: number;
}

interface UiPropRunOptions {
  readonly cookies: readonly UiCookie[];
  readonly durationMs: number;
  readonly height: number;
  readonly outHtml: string;
  readonly screenshotMode: "capture" | "none";
  readonly seed: number;
  readonly spec: UiPropSpec;
  readonly stopMode: "all" | "first-violation";
  readonly url: string;
  readonly width: number;
}

interface UiBrowserBinary {
  readonly bin: string;
  readonly variant: "full" | "headless-shell";
}

interface UiErrorBatch {
  readonly consoleErrors: readonly string[];
  readonly exceptions: readonly string[];
  readonly httpErrors: readonly string[];
}

interface CdpSession {
  readonly close: () => void;
  readonly drainErrors: () => UiErrorBatch;
  readonly evalJson: (expression: string) => Promise<unknown>;
  readonly send: (
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<Readonly<Record<string, unknown>>>;
}

export type {
  CdpSession,
  UiAction,
  UiBrowserBinary,
  UiClickable,
  UiCookie,
  UiDiscovery,
  UiErrorBatch,
  UiProofReport,
  UiPropRule,
  UiPropRunOptions,
  UiPropSpec,
  UiPropStat,
  UiScrollable,
  UiSnapshot,
  UiStepRecord,
  UiViolation,
};
