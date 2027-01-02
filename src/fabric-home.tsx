import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  EmptyState,
  EmptyStateDescription,
  EmptyStateTitle,
} from "tstack-ui-kit";
import type { FabricAppSummary } from "@/lib/fabric-nav";

const EMPTY = 0;

interface FabricHomeProps {
  readonly apps: readonly FabricAppSummary[];
  readonly loading: boolean;
  readonly onOpenRoute: (route: string) => void;
  readonly projectionsCount: number | null;
}

function AppVisibilityBadge({ visibility }: { readonly visibility: string }): React.JSX.Element {
  if (visibility === "owner-only") {
    return <Badge variant="warning">Owner only</Badge>;
  }
  return <Badge variant="success">Team</Badge>;
}

function PlansCountBadge({
  mount,
  projectionsCount,
}: {
  readonly mount: string;
  readonly projectionsCount: number | null;
}): React.JSX.Element | null {
  if (mount !== "/projections" || projectionsCount === null) {
    return null;
  }
  return <Badge variant="info">{`${String(projectionsCount)} plans`}</Badge>;
}

function VersionBadge({ version }: { readonly version: number | null }): React.JSX.Element | null {
  if (version === null) {
    return null;
  }
  return <Badge variant="outline">{`v${String(version)}`}</Badge>;
}

function AppMetaBadges({
  app,
  projectionsCount,
}: {
  readonly app: FabricAppSummary;
  readonly projectionsCount: number | null;
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <AppVisibilityBadge visibility={app.visibility} />
      <PlansCountBadge mount={app.mount} projectionsCount={projectionsCount} />
      <VersionBadge version={app.activeVersion} />
    </div>
  );
}

function FabricAppCard({
  app,
  onOpenRoute,
  projectionsCount,
}: {
  readonly app: FabricAppSummary;
  readonly onOpenRoute: (route: string) => void;
  readonly projectionsCount: number | null;
}): React.JSX.Element {
  return (
    <Card className="transition-colors hover:border-[color:var(--border-strong)]" size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <CardTitle>{app.label}</CardTitle>
            <CardDescription>{app.description}</CardDescription>
          </div>
          <span className="font-mono text-xs text-muted-foreground">{app.route}</span>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <AppMetaBadges app={app} projectionsCount={projectionsCount} />
      </CardContent>
      <CardFooter className="justify-between">
        <span className="font-mono text-xs text-muted-foreground">{`mount ${app.mount}`}</span>
        <Button
          data-testid={`home-open-${app.route.replace(/^\/+/u, "")}`}
          onClick={() => {
            onOpenRoute(app.route);
          }}
          size="sm"
          variant="outline"
        >
          Open
        </Button>
      </CardFooter>
    </Card>
  );
}

function HomeGrid({ apps, loading, onOpenRoute, projectionsCount }: FabricHomeProps): React.JSX.Element {
  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading mounted Fabric apps...</p>;
  }
  if (apps.length === EMPTY) {
    return (
      <EmptyState>
        <EmptyStateTitle>No Fabric apps mounted yet</EmptyStateTitle>
        <EmptyStateDescription>
          Publish an app to /_kernel/publish or run pnpm run fabric:seed to mount your workspace surfaces.
        </EmptyStateDescription>
      </EmptyState>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {apps.map((app) => (
        <FabricAppCard app={app} key={app.mount} onOpenRoute={onOpenRoute} projectionsCount={projectionsCount} />
      ))}
    </div>
  );
}

function FabricHome({ apps, loading, onOpenRoute, projectionsCount }: FabricHomeProps): React.JSX.Element {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto bg-[var(--surface-canvas)] p-6">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <section className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Fabric Home</h1>
            <p className="text-sm text-muted-foreground">
              One persistent workspace bar across every app mounted on this Fabric host.
            </p>
          </div>
          <Badge variant="secondary">{`${String(apps.length)} mounted`}</Badge>
        </section>
        <HomeGrid apps={apps} loading={loading} onOpenRoute={onOpenRoute} projectionsCount={projectionsCount} />
      </div>
    </main>
  );
}

export { FabricHome };
