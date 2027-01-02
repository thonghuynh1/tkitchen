import {
  Alert,
  AlertAction,
  AlertDescription,
  Badge,
  Breadcrumb,
  BreadcrumbButton,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Button,
  ThemeToggle,
  TopNav,
  TopNavActions,
  TopNavBar,
  TopNavBrand,
  TopNavItem,
  TopNavSubBar,
} from "tstack-ui-kit";
import { LogOut, Plus } from "@/components/ui/icons";
import type { MeUser } from "../../modules/identities/web";
import { useEffect } from "react";

interface BoardHeaderProps {
  readonly activeCard?: { readonly title: string } | null;
  readonly onClearActiveCard?: () => void;
  readonly onOpenNewCard: () => void;
  readonly onSignOut: () => void;
  readonly projectionsCount?: number | null;
  readonly user: MeUser;
}

function isEmbeddedFrame(): boolean {
  return "window" in globalThis && globalThis.self !== globalThis.top;
}

function crumbTrailFor(activeCardTitle: string | null): readonly string[] {
  if (activeCardTitle === null) {
    return [];
  }
  return [activeCardTitle];
}

function isRecordObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isCrumbResetData(payload: unknown): boolean {
  return isRecordObject(payload) && payload["type"] === "fabric:crumb-reset";
}

function readCardTitle(card: { readonly title: string } | null): string | null {
  if (card === null) {
    return null;
  }
  return card.title;
}

function useEmbeddedCrumbBridge(activeCardTitle: string | null, onClearActiveCard: (() => void) | undefined): void {
  useEffect((): void => {
    if (!isEmbeddedFrame()) {
      return;
    }
    globalThis.parent.postMessage(
      { trail: crumbTrailFor(activeCardTitle), type: "fabric:crumb" },
      globalThis.location.origin,
    );
  }, [activeCardTitle]);

  useEffect((): (() => void) => {
    function onHostPost(postEvt: MessageEvent<unknown>): void {
      if (postEvt.origin === globalThis.location.origin && isCrumbResetData(postEvt.data) && onClearActiveCard) {
        onClearActiveCard();
      }
    }
    globalThis.addEventListener("message", onHostPost);
    return (): void => {
      globalThis.removeEventListener("message", onHostPost);
    };
  }, [onClearActiveCard]);
}

function StandaloneProjectionsLink({ count }: { readonly count: number | null }): React.JSX.Element | null {
  if (count === null) {
    return null;
  }
  return (
    <TopNavItem data-testid="header-projections-link" href="/projections">
      <span>Projections</span>
      <Badge variant="info">{String(count)}</Badge>
    </TopNavItem>
  );
}

function OwnerBadge({ isOwner }: { readonly isOwner: boolean }): React.JSX.Element | null {
  if (!isOwner) {
    return null;
  }
  return <Badge variant="secondary">Owner</Badge>;
}

function NewCardAction({
  isOwner,
  onOpenNewCard,
}: {
  readonly isOwner: boolean;
  readonly onOpenNewCard: () => void;
}): React.JSX.Element | null {
  if (!isOwner) {
    return null;
  }
  return (
    <Button onClick={onOpenNewCard} size="sm">
      <Plus className="size-3.5" />
      New card
    </Button>
  );
}

function BoardBreadcrumbTail({
  activeCardTitle,
  onClearActiveCard,
}: {
  readonly activeCardTitle: string | null;
  readonly onClearActiveCard: (() => void) | undefined;
}): React.JSX.Element {
  if (activeCardTitle === null) {
    return (
      <BreadcrumbItem>
        <BreadcrumbPage>Waiter Board</BreadcrumbPage>
      </BreadcrumbItem>
    );
  }
  return (
    <>
      <BreadcrumbItem>
        <BreadcrumbButton onClick={onClearActiveCard}>Waiter Board</BreadcrumbButton>
      </BreadcrumbItem>
      <BreadcrumbSeparator />
      <BreadcrumbItem>
        <BreadcrumbPage>{activeCardTitle}</BreadcrumbPage>
      </BreadcrumbItem>
    </>
  );
}

function EmbeddedBoardToolbar({
  onOpenNewCard,
  onSignOut,
  user,
}: {
  readonly onOpenNewCard: () => void;
  readonly onSignOut: () => void;
  readonly user: MeUser;
}): React.JSX.Element {
  return (
    <div className="border-b border-border bg-background/80 px-4 py-2.5 md:px-6">
      <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-base font-semibold tracking-tight text-foreground">Waiter Board</h1>
          <OwnerBadge isOwner={user.isOwner} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <NewCardAction isOwner={user.isOwner} onOpenNewCard={onOpenNewCard} />
          <span className="px-1 text-xs text-muted-foreground" data-testid="signed-in-login">
            {user.login}
          </span>
          <Button onClick={onSignOut} size="sm" variant="outline">
            <LogOut className="size-3.5" />
            Sign out
          </Button>
        </div>
      </div>
    </div>
  );
}

function StandaloneBoardHeader({
  activeCardTitle,
  onClearActiveCard,
  onOpenNewCard,
  onSignOut,
  projectionsCount,
  user,
}: {
  readonly activeCardTitle: string | null;
  readonly onClearActiveCard: (() => void) | undefined;
  readonly onOpenNewCard: () => void;
  readonly onSignOut: () => void;
  readonly projectionsCount: number | null;
  readonly user: MeUser;
}): React.JSX.Element {
  return (
    <TopNav>
      <TopNavBar className="mx-auto w-full max-w-6xl">
        <div className="flex flex-wrap items-center gap-2.5">
          <TopNavBrand>
            <h1 className="text-base font-semibold tracking-tight">Waiter Board</h1>
          </TopNavBrand>
          <StandaloneProjectionsLink count={projectionsCount} />
        </div>
        <TopNavActions>
          <OwnerBadge isOwner={user.isOwner} />
          <span className="px-1 text-xs text-muted-foreground" data-testid="signed-in-login">
            {user.login}
          </span>
          <ThemeToggle />
          <Button onClick={onSignOut} size="sm" variant="outline">
            <LogOut className="size-3.5" />
            Sign out
          </Button>
        </TopNavActions>
      </TopNavBar>
      <TopNavSubBar>
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-2">
          <Breadcrumb>
            <BreadcrumbList>
              <BoardBreadcrumbTail activeCardTitle={activeCardTitle} onClearActiveCard={onClearActiveCard} />
            </BreadcrumbList>
          </Breadcrumb>
          <NewCardAction isOwner={user.isOwner} onOpenNewCard={onOpenNewCard} />
        </div>
      </TopNavSubBar>
    </TopNav>
  );
}

function BoardHeader({
  activeCard = null,
  onClearActiveCard,
  onOpenNewCard,
  onSignOut,
  projectionsCount = null,
  user,
}: BoardHeaderProps): React.JSX.Element {
  const activeCardTitle = readCardTitle(activeCard);
  useEmbeddedCrumbBridge(activeCardTitle, onClearActiveCard);
  if (isEmbeddedFrame()) {
    return <EmbeddedBoardToolbar onOpenNewCard={onOpenNewCard} onSignOut={onSignOut} user={user} />;
  }
  return (
    <StandaloneBoardHeader
      activeCardTitle={activeCardTitle}
      onClearActiveCard={onClearActiveCard}
      onOpenNewCard={onOpenNewCard}
      onSignOut={onSignOut}
      projectionsCount={projectionsCount}
      user={user}
    />
  );
}

function BoardNotice({
  notice,
  onDismiss,
}: {
  readonly notice: string | null;
  readonly onDismiss: () => void;
}): React.JSX.Element | null {
  if (notice === null) {
    return null;
  }
  return (
    <Alert data-testid="board-notice" role="status">
      <AlertDescription className="pr-16">{notice}</AlertDescription>
      <AlertAction>
        <Button onClick={onDismiss} size="sm" variant="ghost">
          Dismiss
        </Button>
      </AlertAction>
    </Alert>
  );
}

export { BoardHeader, BoardNotice };
