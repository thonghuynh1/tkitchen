import { useRef, useState } from "react";
import {
  ChatReplyIcon,
  Check,
  CircleX,
  Clock,
  CloseIcon,
  CornerDownRight,
  LoaderCircle,
  Send,
} from "@/components/ui/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { newId } from "@/lib/adapters/browser-env";
import { applyWaiterMention, findWaiterMentionMatch, groupChatThreads } from "@/lib/board-state";
import type { WaiterMentionMatch } from "@/lib/board-state";
import type { WebCard, WebCardId } from "../../modules/cards/web";
import type { WebChatEntry, WebChatEntryId, WebWaiterLabel } from "../../modules/chat/web";

type CardPanelTab = "chat" | "plan";

function tabButtonVariant(activeTab: CardPanelTab, tab: CardPanelTab): "default" | "ghost" {
  if (activeTab === tab) {
    return "default";
  }
  return "ghost";
}

function CardViewTabs({
  activeTab,
  onSelect,
  visible,
}: {
  readonly activeTab: CardPanelTab;
  readonly onSelect: (tab: CardPanelTab) => void;
  readonly visible: boolean;
}): React.JSX.Element | null {
  if (!visible) {
    return null;
  }
  return (
    <div role="tablist" aria-label="Card views" className="flex items-center gap-1 rounded-md border p-0.5">
      <Button
        variant={tabButtonVariant(activeTab, "chat")}
        size="sm"
        role="tab"
        aria-selected={activeTab === "chat"}
        data-testid="card-tab-chat"
        onClick={() => {
          onSelect("chat");
        }}
      >
        Chat
      </Button>
      <Button
        variant={tabButtonVariant(activeTab, "plan")}
        size="sm"
        role="tab"
        aria-selected={activeTab === "plan"}
        data-testid="card-tab-plan"
        onClick={() => {
          onSelect("plan");
        }}
      >
        Plan
      </Button>
    </div>
  );
}

interface CardChatPanelProps {
  readonly card: WebCard;
  readonly entries: readonly WebChatEntry[];
  readonly loading: boolean;
  readonly errorNotice: string | null;
  readonly initialTab?: CardPanelTab;
  readonly planSlot?: React.ReactNode;
  readonly onClose: () => void;
  readonly onPostEntry: (
    cardId: WebCardId,
    text: string,
    replyToId: WebChatEntryId | null,
    orderSlip: string,
  ) => Promise<boolean>;
  readonly onRetryWaiter: (entryId: WebChatEntryId) => Promise<void>;
}

interface EntryRowProps {
  readonly entry: WebChatEntry;
  readonly isReply: boolean;
  readonly onReply: (entry: WebChatEntry) => void;
  readonly onRetryWaiter: (entryId: WebChatEntryId) => Promise<void>;
}

type WaiterBadgeVariant = "default" | "secondary" | "outline" | "destructive";

interface WaiterLabelView {
  readonly text: string;
  readonly variant: WaiterBadgeVariant;
  readonly Icon: typeof Clock;
}

function waiterLabelView(label: WebWaiterLabel): WaiterLabelView {
  switch (label.status) {
    case "sending":
      return { text: "sending…", variant: "outline", Icon: Clock };
    case "received":
      return { text: "received", variant: "default", Icon: Check };
    case "thinking":
      return { text: "thinking…", variant: "secondary", Icon: LoaderCircle };
    case "replied":
      return { text: "replied", variant: "default", Icon: ChatReplyIcon };
    case "not_answered":
      return {
        text: label.reason === undefined ? "not answered" : "not answered · " + label.reason,
        variant: "destructive",
        Icon: CircleX,
      };
    case "not_delivered":
      return { text: "not delivered", variant: "destructive", Icon: CircleX };
  }
}

interface WaiterStatusLabelProps {
  readonly label: WebWaiterLabel;
  readonly onRetryWaiter: (entryId: WebChatEntryId) => Promise<void>;
  readonly entryId: WebChatEntryId;
}

function WaiterStatusLabel({ label, entryId, onRetryWaiter }: WaiterStatusLabelProps): React.JSX.Element {
  const view = waiterLabelView(label);
  const retryable = label.status === "not_answered" || label.status === "not_delivered";
  const Icon = view.Icon;
  return (
    <span data-testid="waiter-label" data-waiter-status={label.status} className="flex items-center gap-1.5">
      <Badge variant={view.variant} className="gap-1">
        <Icon className="size-3" />
        {view.text}
      </Badge>
      {retryable ? (
        <Button
          variant="outline"
          size="sm"
          aria-label="Retry waiter ping"
          onClick={() => {
            void onRetryWaiter(entryId);
          }}
        >
          Retry
        </Button>
      ) : null}
    </span>
  );
}

function EntryRow({ entry, isReply, onReply, onRetryWaiter }: EntryRowProps): React.JSX.Element {
  return (
    <div
      data-testid={"chat-entry-" + String(entry.seq)}
      data-entry-seq={String(entry.seq)}
      className={isReply ? "ml-6 border-l-2 border-border pl-3 py-1" : "rounded-md border bg-card p-2.5"}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold">{entry.authorLogin}</span>
          <span className="text-[11px] text-muted-foreground">#{entry.seq}</span>
          {entry.authorId === "waiter" ? (
            <Badge variant="default" data-testid="waiter-badge">
              waiter
            </Badge>
          ) : null}
          {entry.mentionsWaiter ? <Badge variant="secondary">@waiter</Badge> : null}
          {entry.waiter !== null ? (
            <WaiterStatusLabel label={entry.waiter} entryId={entry.id} onRetryWaiter={onRetryWaiter} />
          ) : null}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            onReply(entry);
          }}
        >
          <CornerDownRight className="size-3" />
          Reply
        </Button>
      </div>
      <p className="mt-1 text-sm whitespace-pre-wrap">{entry.text}</p>
    </div>
  );
}

function CardChatPanel({
  card,
  entries,
  loading,
  errorNotice,
  initialTab = "chat",
  planSlot = null,
  onClose,
  onPostEntry,
  onRetryWaiter,
}: CardChatPanelProps): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<CardPanelTab>(initialTab);
  const [draft, setDraft] = useState("");
  const [mentionMatch, setMentionMatch] = useState<WaiterMentionMatch | null>(null);
  const [replyingTo, setReplyingTo] = useState<WebChatEntry | null>(null);
  const [sending, setSending] = useState(false);
  const orderSlip = useRef<string | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  const threads = groupChatThreads(entries);

  function updateDraft(nextText: string, cursor: number): void {
    if (nextText !== "") orderSlip.current ??= newId();
    setDraft(nextText);
    setMentionMatch(findWaiterMentionMatch(nextText, cursor));
  }

  function pickWaiterMention(): void {
    if (mentionMatch === null) return;
    const applied = applyWaiterMention(draft, mentionMatch);
    setDraft(applied.nextText);
    setMentionMatch(null);
    const area = composerRef.current;
    if (area !== null) {
      area.focus();
      area.setSelectionRange(applied.nextCursor, applied.nextCursor);
    }
  }

  async function submitDraft(): Promise<void> {
    const trimmed = draft.trim();
    if (trimmed === "" || sending || orderSlip.current === null) return;
    setSending(true);
    const ok = await onPostEntry(card.id, trimmed, replyingTo?.id ?? null, orderSlip.current);
    setSending(false);
    if (ok) {
      orderSlip.current = null;
      setDraft("");
      setMentionMatch(null);
      setReplyingTo(null);
    }
  }

  function onComposerKeyDown(keyEvt: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (mentionMatch !== null) {
      if (keyEvt.key === "Enter" || keyEvt.key === "Tab") {
        keyEvt.preventDefault();
        pickWaiterMention();
        return;
      }
      if (keyEvt.key === "Escape") {
        keyEvt.preventDefault();
        setMentionMatch(null);
        return;
      }
    }
    if (keyEvt.key === "Enter" && !keyEvt.shiftKey) {
      keyEvt.preventDefault();
      void submitDraft();
    }
  }

  return (
    <Card data-testid="card-chat-panel" data-card-id={card.id} className="flex flex-col">
      <CardHeader className="flex-row items-center justify-between border-b pb-3">
        <div className="flex items-center gap-3">
          <div>
            <CardTitle>{card.title}</CardTitle>
            <p className="text-xs text-muted-foreground">Live thread ({entries.length})</p>
          </div>
          <CardViewTabs activeTab={activeTab} onSelect={setActiveTab} visible={planSlot !== null} />
        </div>
        <Button variant="ghost" size="icon" aria-label="Close chat" onClick={onClose}>
          <CloseIcon className="size-4" />
        </Button>
      </CardHeader>
      {activeTab === "plan" && planSlot}
      {activeTab === "chat" && (
        <>
          <CardContent className="flex max-h-96 flex-col gap-3 overflow-y-auto py-4">
            {loading ? <p className="text-sm text-muted-foreground">Loading thread...</p> : null}
            {!loading && threads.length === 0 ? (
              <p className="text-sm text-muted-foreground">No entries yet. Start the thread or mention @waiter.</p>
            ) : null}
            {threads.map(({ root, replies }) => (
              <div key={root.id} className="flex flex-col gap-1.5">
                <EntryRow entry={root} isReply={false} onReply={setReplyingTo} onRetryWaiter={onRetryWaiter} />
                {replies.map((reply) => (
                  <EntryRow
                    key={reply.id}
                    entry={reply}
                    isReply={true}
                    onReply={setReplyingTo}
                    onRetryWaiter={onRetryWaiter}
                  />
                ))}
              </div>
            ))}
            {errorNotice !== null ? <p className="text-xs text-destructive">{errorNotice}</p> : null}
          </CardContent>
          <CardFooter className="flex-col items-stretch gap-2">
            {replyingTo !== null ? (
              <div className="flex items-center justify-between rounded bg-background px-2.5 py-1 text-xs">
                <span className="truncate text-muted-foreground">
                  Replying to {replyingTo.authorLogin}: {replyingTo.text}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Cancel reply"
                  onClick={() => {
                    setReplyingTo(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            ) : null}
            <div className="relative flex flex-col gap-2">
              {mentionMatch !== null ? (
                <div
                  role="listbox"
                  aria-label="Mention picker"
                  data-testid="mention-picker"
                  className="absolute bottom-full left-0 z-20 mb-1 w-52 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
                >
                  <button
                    type="button"
                    role="option"
                    aria-selected="true"
                    data-testid="mention-option-waiter"
                    onMouseDown={(mouseEvt) => {
                      mouseEvt.preventDefault();
                      pickWaiterMention();
                    }}
                    onClick={pickWaiterMention}
                    className="flex w-full cursor-pointer items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
                  >
                    <span className="font-medium">@waiter</span>
                    <span className="text-xs text-muted-foreground">Mention waiter</span>
                  </button>
                </div>
              ) : null}
              <Textarea
                ref={composerRef}
                aria-label="Chat composer"
                placeholder="Write a note... Type @ to mention @waiter"
                value={draft}
                disabled={sending}
                onChange={(changeEvt) => {
                  const area = changeEvt.currentTarget;
                  updateDraft(area.value, area.selectionStart ?? area.value.length);
                }}
                onKeyDown={onComposerKeyDown}
              />
              <div className="flex justify-end">
                <Button
                  disabled={sending || draft.trim() === ""}
                  onClick={() => {
                    void submitDraft();
                  }}
                >
                  <Send className="size-3.5" />
                  Send
                </Button>
              </div>
            </div>
          </CardFooter>
        </>
      )}
    </Card>
  );
}

export { CardChatPanel };
export type { CardPanelTab };
