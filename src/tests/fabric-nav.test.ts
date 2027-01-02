import {
  buildEmbedUrl,
  fetchFabricApps,
  filterVisibleFabricApps,
  matchAppForPath,
  mountTestId,
} from "../lib/fabric-nav.ts";
import { expect, it } from "vitest";
import type { FabricAppSummary } from "../lib/fabric-nav.ts";

const HTTP_NOT_FOUND = 404;
const VER_ONE = 1;
const VER_TWO = 2;
const VER_THREE = 3;
const TWO_VISIBLE = 2;

function summarizeApps(apps: readonly FabricAppSummary[] | null): readonly (readonly unknown[])[] {
  if (apps === null) {
    return [];
  }
  return apps.map((app) => [app.label, app.mount, app.route, app.visibility, app.activeVersion]);
}

it("fetches, labels, maps / to /board, and sorts mounted Fabric apps", { timeout: 5000 }, async () => {
  expect.hasAssertions();
  const apps = await fetchFabricApps(async () =>
    Response.json({
      apps: [
        { activeVersion: VER_TWO, mount: "/memory", visibility: "owner-only" },
        { activeVersion: VER_ONE, mount: "/custom-lab", visibility: "owner-only" },
        { activeVersion: VER_ONE, mount: "/ui-kit", visibility: "team" },
        { activeVersion: VER_THREE, mount: "/", visibility: "team" },
        { activeVersion: VER_ONE, mount: "/projections", visibility: "team" },
      ],
      ok: true,
    }),
  );
  expect(summarizeApps(apps)).toStrictEqual([
    ["Waiter Board", "/", "/board", "team", VER_THREE],
    ["Projections", "/projections", "/projections", "team", VER_ONE],
    ["UI Kit", "/ui-kit", "/ui-kit", "team", VER_ONE],
    ["Memory", "/memory", "/memory", "owner-only", VER_TWO],
    ["Custom Lab", "/custom-lab", "/custom-lab", "owner-only", VER_ONE],
  ]);
});

it("returns null on standalone non-Fabric hosts when /_kernel/apps is absent", { timeout: 5000 }, async () => {
  expect.hasAssertions();
  const apps = await fetchFabricApps(async () => new Response("Not Found", { status: HTTP_NOT_FOUND }));
  expect(apps).toBeNull();
});

function matchMount(pathname: string, sample: readonly FabricAppSummary[]): string | null {
  const found = matchAppForPath(pathname, sample);
  if (found === null) {
    return null;
  }
  return found.mount;
}

it("matches shell paths to apps, builds embed URLs, and filters owner-only mounts", { timeout: 5000 }, () => {
  expect.hasAssertions();
  const sample = [
    {
      activeVersion: VER_ONE,
      description: "Board",
      label: "Waiter Board",
      mount: "/",
      route: "/board",
      visibility: "team",
    },
    {
      activeVersion: VER_ONE,
      description: "Kit",
      label: "UI Kit",
      mount: "/ui-kit",
      route: "/ui-kit",
      visibility: "team",
    },
    {
      activeVersion: VER_ONE,
      description: "Mem",
      label: "Memory",
      mount: "/memory",
      route: "/memory",
      visibility: "owner-only",
    },
  ];
  expect({
    boardMount: matchMount("/board", sample),
    embedUrl: buildEmbedUrl({ hash: "#mockups", pathname: "/ui-kit", search: "" }),
    homeMatch: matchAppForPath("/", sample),
    memoryMount: matchMount("/memory/pulse", sample),
    nonOwnerCount: filterVisibleFabricApps({ apps: sample, isOwner: false }).length,
    testIds: [mountTestId("/projections"), mountTestId("/ui-kit"), mountTestId("/memory")],
  }).toStrictEqual({
    boardMount: "/",
    embedUrl: "/ui-kit?embed=1#mockups",
    homeMatch: null,
    memoryMount: "/memory",
    nonOwnerCount: TWO_VISIBLE,
    testIds: ["header-projections-link", "header-ui-kit-link", "header-memory-link"],
  });
});
