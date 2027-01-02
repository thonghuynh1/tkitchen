interface FabricAppSummary {
  readonly activeVersion: number | null;
  readonly description: string;
  readonly label: string;
  readonly mount: string;
  readonly route: string;
  readonly visibility: string;
}

const KNOWN_LABELS: Readonly<Record<string, string>> = {
  "/": "Waiter Board",
  "/memory": "Memory",
  "/projections": "Projections",
  "/ui-kit": "UI Kit",
};

const KNOWN_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "/": "Live collaboration board, cards, and @waiter threads.",
  "/memory": "Personal session transcripts, Pulse scoreboard, and promoted lessons.",
  "/projections": "Interactive architecture graphs, plan diffs, and design decisions.",
  "/ui-kit": "Shared Projections design tokens, primitives, and Mockups Studio.",
};

const KNOWN_ORDER: Readonly<Record<string, number>> = {
  "/": 0,
  "/memory": 3,
  "/projections": 1,
  "/ui-kit": 2,
};

const BOARD_ROUTE = "/board";
const DEFAULT_ORDER = 99;
const EMPTY = 0;
const FIRST_CHAR = 1;

function capitalizeWord(word: string): string {
  return word.slice(EMPTY, FIRST_CHAR).toUpperCase() + word.slice(FIRST_CHAR);
}

function formatMountLabel(mount: string): string {
  const known = KNOWN_LABELS[mount];
  if (typeof known === "string") {
    return known;
  }
  const slug = mount.replace(/^\/+/u, "");
  if (slug.length === EMPTY) {
    return "Home";
  }
  return slug
    .split("-")
    .map((part) => capitalizeWord(part))
    .join(" ");
}

function describeMount(mount: string): string {
  const known = KNOWN_DESCRIPTIONS[mount];
  if (typeof known === "string") {
    return known;
  }
  return `Dynamic Fabric app mounted at ${mount}.`;
}

function routeForMount(mount: string): string {
  if (mount === "/") {
    return BOARD_ROUTE;
  }
  return mount;
}

function sortOrderFor(mount: string): number {
  const known = KNOWN_ORDER[mount];
  if (typeof known === "number") {
    return known;
  }
  return DEFAULT_ORDER;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readVisibility(raw: Readonly<Record<string, unknown>>): string {
  const { visibility } = raw;
  if (typeof visibility === "string" && visibility !== "") {
    return visibility;
  }
  return "team";
}

function readVersionNumber(raw: Readonly<Record<string, unknown>>): number | null {
  const { activeVersion } = raw;
  if (typeof activeVersion === "number" && Number.isFinite(activeVersion)) {
    return activeVersion;
  }
  return null;
}

function parseAppEntry(raw: unknown): FabricAppSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  const { mount } = raw;
  if (typeof mount !== "string" || mount === "") {
    return null;
  }
  return {
    activeVersion: readVersionNumber(raw),
    description: describeMount(mount),
    label: formatMountLabel(mount),
    mount,
    route: routeForMount(mount),
    visibility: readVisibility(raw),
  };
}

function sortApps(apps: readonly FabricAppSummary[]): readonly FabricAppSummary[] {
  return apps.toSorted((left, right) => {
    const orderDiff = sortOrderFor(left.mount) - sortOrderFor(right.mount);
    if (orderDiff !== EMPTY) {
      return orderDiff;
    }
    return left.mount.localeCompare(right.mount);
  });
}

function parseFabricAppsPayload(payload: unknown): readonly FabricAppSummary[] | null {
  if (!isRecord(payload) || !Array.isArray(payload["apps"])) {
    return null;
  }
  const apps: FabricAppSummary[] = [];
  for (const item of payload["apps"]) {
    const parsed = parseAppEntry(item);
    if (parsed !== null) {
      apps.push(parsed);
    }
  }
  return sortApps(apps);
}

async function fetchFabricApps(fetchFn: typeof fetch = fetch): Promise<readonly FabricAppSummary[] | null> {
  try {
    const res = await fetchFn("/_kernel/apps", { headers: { accept: "application/json" } });
    if (!res.ok) {
      return null;
    }
    const body: unknown = await res.json();
    return parseFabricAppsPayload(body);
  } catch {
    return null;
  }
}

function filterVisibleFabricApps(options: {
  readonly apps: readonly FabricAppSummary[];
  readonly isOwner: boolean;
}): readonly FabricAppSummary[] {
  if (options.isOwner) {
    return options.apps;
  }
  return options.apps.filter((app) => app.visibility !== "owner-only");
}

function isRouteMatch(route: string, pathname: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`);
}

function matchAppForPath(pathname: string, apps: readonly FabricAppSummary[]): FabricAppSummary | null {
  if (pathname === "/" || pathname === "") {
    return null;
  }
  return apps.find((app) => isRouteMatch(app.route, pathname)) ?? null;
}

function buildEmbedUrl(locationParts: {
  readonly hash: string;
  readonly pathname: string;
  readonly search: string;
}): string {
  const params = new URLSearchParams(locationParts.search);
  params.set("embed", "1");
  const query = params.toString();
  return `${locationParts.pathname}?${query}${locationParts.hash}`;
}

function mountTestId(mount: string): string {
  if (mount === "/projections") {
    return "header-projections-link";
  }
  if (mount === "/ui-kit") {
    return "header-ui-kit-link";
  }
  if (mount === "/memory") {
    return "header-memory-link";
  }
  if (mount === "/") {
    return "header-board-link";
  }
  return `header-mount-${mount.replace(/^\/+/u, "")}`;
}

export { buildEmbedUrl, fetchFabricApps, filterVisibleFabricApps, matchAppForPath, mountTestId };
export type { FabricAppSummary };
