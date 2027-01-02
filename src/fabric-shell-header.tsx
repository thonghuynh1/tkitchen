import {
  Badge,
  Breadcrumb,
  BreadcrumbButton,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Separator,
  ThemeToggle,
  TopNav,
  TopNavActions,
  TopNavBar,
  TopNavBrand,
  TopNavItem,
  TopNavLinks,
  TopNavSubBar,
} from "tstack-ui-kit";
import type { FabricAppSummary } from "@/lib/fabric-nav";
import { mountTestId } from "@/lib/fabric-nav";

const EMPTY = 0;
const PRIMARY_BUTTON = 0;

interface ShellHeaderProps {
  readonly activeApp: FabricAppSummary | null;
  readonly apps: readonly FabricAppSummary[];
  readonly onNavigate: (route: string) => void;
  readonly onResetAppCrumb: () => void;
  readonly pathname: string;
  readonly projectionsCount: number | null;
  readonly trail: readonly string[];
}

function isPlainNavigationClick(clickEvt: React.MouseEvent<HTMLAnchorElement>): boolean {
  return (
    clickEvt.button === PRIMARY_BUTTON &&
    !clickEvt.metaKey &&
    !clickEvt.ctrlKey &&
    !clickEvt.shiftKey &&
    !clickEvt.altKey
  );
}

function NavAppBadge({
  app,
  projectionsCount,
}: {
  readonly app: FabricAppSummary;
  readonly projectionsCount: number | null;
}): React.JSX.Element | null {
  if (app.mount === "/projections" && projectionsCount !== null) {
    return <Badge variant="info">{String(projectionsCount)}</Badge>;
  }
  if (app.visibility === "owner-only") {
    return <Badge variant="warning">Private</Badge>;
  }
  return null;
}

function ShellNavLinks({
  activeApp,
  apps,
  onNavigate,
  projectionsCount,
}: {
  readonly activeApp: FabricAppSummary | null;
  readonly apps: readonly FabricAppSummary[];
  readonly onNavigate: (route: string) => void;
  readonly projectionsCount: number | null;
}): React.JSX.Element {
  return (
    <TopNavLinks>
      <TopNavItem
        active={activeApp === null}
        data-testid="header-home-link"
        href="/"
        onClick={(clickEvt) => {
          if (isPlainNavigationClick(clickEvt)) {
            clickEvt.preventDefault();
            onNavigate("/");
          }
        }}
      >
        Home
      </TopNavItem>
      {apps.map((app) => (
        <TopNavItem
          active={activeApp !== null && activeApp.mount === app.mount}
          data-testid={mountTestId(app.mount)}
          href={app.route}
          key={app.mount}
          onClick={(clickEvt) => {
            if (isPlainNavigationClick(clickEvt)) {
              clickEvt.preventDefault();
              onNavigate(app.route);
            }
          }}
        >
          <span>{app.label}</span>
          <NavAppBadge app={app} projectionsCount={projectionsCount} />
        </TopNavItem>
      ))}
    </TopNavLinks>
  );
}

function ShellBreadcrumbTail({
  activeApp,
  onResetAppCrumb,
  trail,
}: {
  readonly activeApp: FabricAppSummary | null;
  readonly onResetAppCrumb: () => void;
  readonly trail: readonly string[];
}): React.JSX.Element {
  if (activeApp === null) {
    return (
      <BreadcrumbItem>
        <BreadcrumbPage>Home</BreadcrumbPage>
      </BreadcrumbItem>
    );
  }
  if (trail.length === EMPTY) {
    return (
      <BreadcrumbItem>
        <BreadcrumbPage>{activeApp.label}</BreadcrumbPage>
      </BreadcrumbItem>
    );
  }
  return (
    <>
      <BreadcrumbItem>
        <BreadcrumbButton onClick={onResetAppCrumb}>{activeApp.label}</BreadcrumbButton>
      </BreadcrumbItem>
      {trail.map((segment) => (
        <span className="contents" key={segment}>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{segment}</BreadcrumbPage>
          </BreadcrumbItem>
        </span>
      ))}
    </>
  );
}

function ShellSubBar({
  activeApp,
  onNavigate,
  onResetAppCrumb,
  pathname,
  trail,
}: {
  readonly activeApp: FabricAppSummary | null;
  readonly onNavigate: (route: string) => void;
  readonly onResetAppCrumb: () => void;
  readonly pathname: string;
  readonly trail: readonly string[];
}): React.JSX.Element {
  return (
    <TopNavSubBar>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbButton
              onClick={() => {
                onNavigate("/");
              }}
            >
              Fabric
            </BreadcrumbButton>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <ShellBreadcrumbTail activeApp={activeApp} onResetAppCrumb={onResetAppCrumb} trail={trail} />
        </BreadcrumbList>
      </Breadcrumb>
      <span className="font-mono text-xs text-muted-foreground">{pathname}</span>
    </TopNavSubBar>
  );
}

function ShellHeader({
  activeApp,
  apps,
  onNavigate,
  onResetAppCrumb,
  pathname,
  projectionsCount,
  trail,
}: ShellHeaderProps): React.JSX.Element {
  return (
    <TopNav>
      <TopNavBar>
        <div className="flex flex-wrap items-center gap-2.5">
          <TopNavBrand>
            <span className="inline-flex size-5 items-center justify-center rounded-sm bg-[var(--lens)] text-[11px] font-bold text-[var(--lens-foreground)]">
              F
            </span>
            <span>Fabric</span>
          </TopNavBrand>
          <Separator className="h-4" orientation="vertical" />
          <ShellNavLinks
            activeApp={activeApp}
            apps={apps}
            onNavigate={onNavigate}
            projectionsCount={projectionsCount}
          />
        </div>
        <TopNavActions>
          <ThemeToggle />
        </TopNavActions>
      </TopNavBar>
      <ShellSubBar
        activeApp={activeApp}
        onNavigate={onNavigate}
        onResetAppCrumb={onResetAppCrumb}
        pathname={pathname}
        trail={trail}
      />
    </TopNav>
  );
}

export { ShellHeader };
