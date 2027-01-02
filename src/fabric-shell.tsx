import { buildEmbedUrl, fetchFabricApps, filterVisibleFabricApps, matchAppForPath } from "@/lib/fabric-nav";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FabricAppSummary } from "@/lib/fabric-nav";
import { FabricHome } from "@/fabric-home";
import { ShellHeader } from "@/fabric-shell-header";
import { fetchMe } from "@/lib/board-api";
import { fetchProjectionsIndex } from "@/lib/projections-link";

interface ShellLocation {
  readonly hash: string;
  readonly pathname: string;
  readonly search: string;
}

function readBrowserLocation(): ShellLocation {
  const { hash, pathname, search } = globalThis.location;
  return { hash, pathname, search };
}

function startDetached(task: () => Promise<void>): void {
  const promise = task();
  if (typeof promise.then !== "function") {
    throw new TypeError("Expected promise");
  }
}

function isCrumbPost(payload: unknown): payload is { readonly trail?: unknown; readonly type: "fabric:crumb" } {
  return typeof payload === "object" && payload !== null && "type" in payload && payload.type === "fabric:crumb";
}

function extractCrumbTrail(payload: unknown): readonly string[] | null {
  if (!isCrumbPost(payload)) {
    return null;
  }
  if (!Array.isArray(payload.trail)) {
    return [];
  }
  return payload.trail.filter((entry): entry is string => typeof entry === "string" && entry !== "");
}

function resolveViewerIsOwner(meOutcome: Awaited<ReturnType<typeof fetchMe>>): boolean {
  if (!meOutcome.ok || !meOutcome.data.ok) {
    return true;
  }
  return meOutcome.data.user.isOwner;
}

function useShellData(): {
  readonly apps: readonly FabricAppSummary[];
  readonly loading: boolean;
  readonly projectionsCount: number | null;
} {
  const [apps, setApps] = useState<readonly FabricAppSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [projectionsCount, setProjectionsCount] = useState<number | null>(null);

  useEffect((): (() => void) => {
    let cancelled = false;
    async function load(): Promise<void> {
      const [fetchedApps, projState, meOutcome] = await Promise.all([
        fetchFabricApps(),
        fetchProjectionsIndex(),
        fetchMe(),
      ]);
      if (cancelled) {
        return;
      }
      const isOwner = resolveViewerIsOwner(meOutcome);
      setApps(filterVisibleFabricApps({ apps: fetchedApps ?? [], isOwner }));
      if (projState.available) {
        setProjectionsCount(projState.plans.length);
      }
      setLoading(false);
    }
    startDetached(load);
    return (): void => {
      cancelled = true;
    };
  }, []);

  return { apps, loading, projectionsCount };
}

function useShellNavigation(): {
  readonly location: ShellLocation;
  readonly navigate: (route: string) => void;
  readonly trail: readonly string[];
} {
  const [location, setLocation] = useState<ShellLocation>(readBrowserLocation);
  const [trail, setTrail] = useState<readonly string[]>([]);

  const navigate = useCallback((route: string): void => {
    globalThis.history.pushState(null, "", route);
    setLocation(readBrowserLocation());
    setTrail([]);
  }, []);

  useEffect((): (() => void) => {
    function onPopState(): void {
      setLocation(readBrowserLocation());
      setTrail([]);
    }
    function onFramePost(postEvt: MessageEvent<unknown>): void {
      if (postEvt.origin !== globalThis.location.origin) {
        return;
      }
      const nextTrail = extractCrumbTrail(postEvt.data);
      if (nextTrail !== null) {
        setTrail(nextTrail);
      }
    }
    globalThis.addEventListener("popstate", onPopState);
    globalThis.addEventListener("message", onFramePost);
    return (): void => {
      globalThis.removeEventListener("popstate", onPopState);
      globalThis.removeEventListener("message", onFramePost);
    };
  }, []);

  return { location, navigate, trail };
}

function ShellViewport({
  activeApp,
  apps,
  frameRef,
  loading,
  location,
  onNavigate,
  projectionsCount,
}: {
  readonly activeApp: FabricAppSummary | null;
  readonly apps: readonly FabricAppSummary[];
  readonly frameRef: React.RefObject<HTMLIFrameElement | null>;
  readonly loading: boolean;
  readonly location: ShellLocation;
  readonly onNavigate: (route: string) => void;
  readonly projectionsCount: number | null;
}): React.JSX.Element {
  if (activeApp === null) {
    return <FabricHome apps={apps} loading={loading} onOpenRoute={onNavigate} projectionsCount={projectionsCount} />;
  }
  return (
    <iframe
      className="min-h-0 w-full flex-1 border-0 bg-[var(--surface-canvas)]"
      data-testid="fabric-shell-frame"
      key={activeApp.mount}
      ref={frameRef}
      src={buildEmbedUrl(location)}
      title={activeApp.label}
    />
  );
}

function postResetToFrame(frame: HTMLIFrameElement | null): void {
  if (frame === null) {
    return;
  }
  const { contentWindow } = frame;
  if (contentWindow !== null) {
    contentWindow.postMessage({ type: "fabric:crumb-reset" }, globalThis.location.origin);
  }
}

function FabricShell(): React.JSX.Element {
  const { apps, loading, projectionsCount } = useShellData();
  const { location, navigate, trail } = useShellNavigation();
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const activeApp = matchAppForPath(location.pathname, apps);

  return (
    <div className="flex h-screen w-full flex-col overflow-hidden bg-background text-foreground">
      <ShellHeader
        activeApp={activeApp}
        apps={apps}
        onNavigate={navigate}
        onResetAppCrumb={() => {
          postResetToFrame(frameRef.current);
        }}
        pathname={location.pathname}
        projectionsCount={projectionsCount}
        trail={trail}
      />
      <ShellViewport
        activeApp={activeApp}
        apps={apps}
        frameRef={frameRef}
        loading={loading}
        location={location}
        onNavigate={navigate}
        projectionsCount={projectionsCount}
      />
    </div>
  );
}

export { FabricShell };
