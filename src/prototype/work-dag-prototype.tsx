// PROTOTYPE (throwaway): Three structurally different per-card @waiter Work DAG UI variants
// for tkitchen's waiter board, switchable via `?variant=A|B|C` and the floating bottom bar.
import { useEffect, useMemo, useState } from "react";
import { Bot, CheckCircle2, Clock, GitBranch, Layers, MessageSquare, Play, RotateCcw, Send, Sparkles, Square } from "lucide-react";
import {
  INITIAL_BOARD_CARDS,
  INITIAL_CHAT,
  computeCones,
  createInitialTasks,
  stepSimulation,
} from "./work-dag-data";
import type { ProtoChatMessage, TaskStatus, WorkDagTask } from "./work-dag-data";

type ProtoVariant = "A" | "B" | "C";

const VARIANTS: readonly { readonly key: ProtoVariant; readonly label: string }[] = [
  { key: "A", label: "A (Chat | Work DAG Tabs)" },
  { key: "B", label: "B (Wide Split: Chat + DAG + Queue)" },
  { key: "C", label: "C (Wave Swimlanes, No Wires)" },
];

function readVariant(): ProtoVariant {
  const raw = new URLSearchParams(window.location.search).get("variant");
  return raw === "A" || raw === "B" || raw === "C" ? raw : "B";
}

function writeVariant(v: ProtoVariant): void {
  const url = new URL(window.location.href);
  url.searchParams.set("variant", v);
  window.history.replaceState(null, "", url.toString());
}

const STATUS_STYLE: Record<
  TaskStatus,
  { readonly label: string; readonly pill: string; readonly cardBorder: string; readonly fill: string; readonly stroke: string }
> = {
  done: {
    label: "Done",
    pill: "bg-emerald-100 text-emerald-800 border-emerald-300",
    cardBorder: "border-emerald-400 bg-emerald-50/50",
    fill: "#ecfdf5",
    stroke: "#10b981",
  },
  verifying: {
    label: "Verifying",
    pill: "bg-sky-100 text-sky-800 border-sky-300",
    cardBorder: "border-sky-400 bg-sky-50/60",
    fill: "#f0f9ff",
    stroke: "#0284c7",
  },
  active: {
    label: "Active",
    pill: "bg-amber-100 text-amber-900 border-amber-400",
    cardBorder: "border-amber-400 bg-amber-50/70",
    fill: "#fffbeb",
    stroke: "#d97706",
  },
  ready: {
    label: "Ready",
    pill: "bg-violet-100 text-violet-800 border-violet-300",
    cardBorder: "border-violet-300 bg-violet-50/40",
    fill: "#f5f3ff",
    stroke: "#7c3aed",
  },
  waiting: {
    label: "Waiting",
    pill: "bg-slate-100 text-slate-600 border-slate-300",
    cardBorder: "border-slate-200 bg-white",
    fill: "#ffffff",
    stroke: "#94a3b8",
  },
  blocked: {
    label: "Blocked",
    pill: "bg-red-100 text-red-800 border-red-300",
    cardBorder: "border-red-400 bg-red-50/50",
    fill: "#fef2f2",
    stroke: "#dc2626",
  },
};

const WAVES: readonly { readonly id: "W0" | "W1" | "W2"; readonly title: string; readonly bg: string; readonly border: string }[] = [
  { id: "W0", title: "Foundation & Schema", bg: "#ecfdf5", border: "#6ee7b7" },
  { id: "W1", title: "Backend & Live SSE", bg: "#eff6ff", border: "#93c5fd" },
  { id: "W2", title: "Board UI & Verification", bg: "#f8fafc", border: "#cbd5e1" },
];

interface PositionedTask {
  readonly task: WorkDagTask;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface WaveRect {
  readonly id: "W0" | "W1" | "W2";
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly bg: string;
  readonly border: string;
  readonly doneCount: number;
  readonly totalCount: number;
}

function layoutWorkDag(tasks: readonly WorkDagTask[], compact: boolean): {
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly PositionedTask[];
  readonly waves: readonly WaveRect[];
} {
  const cardW = compact ? 156 : 178;
  const cardH = compact ? 64 : 70;
  const gapX = compact ? 14 : 20;
  const gapY = 26;
  const padX = 16;
  const padTop = 38;
  const padBot = 16;
  const waveGap = 24;

  const byWave = new Map<string, WorkDagTask[]>();
  for (const t of tasks) {
    const list = byWave.get(t.wave) ?? [];
    list.push(t);
    byWave.set(t.wave, list);
  }

  const maxCols = compact ? 2 : 3;
  const innerW = maxCols * cardW + (maxCols - 1) * gapX;
  const boxW = innerW + padX * 2;
  const nodes: PositionedTask[] = [];
  const waves: WaveRect[] = [];
  let cursorY = 16;

  for (const w of WAVES) {
    const list = byWave.get(w.id) ?? [];
    if (list.length === 0) continue;
    const rows = Math.ceil(list.length / maxCols);
    const boxH = padTop + rows * cardH + Math.max(0, rows - 1) * gapY + padBot;
    waves.push({
      id: w.id,
      title: w.title,
      x: 16,
      y: cursorY,
      w: boxW,
      h: boxH,
      bg: w.bg,
      border: w.border,
      doneCount: list.filter((t) => t.status === "done").length,
      totalCount: list.length,
    });

    list.forEach((task, idx) => {
      const row = Math.floor(idx / maxCols);
      const col = idx % maxCols;
      const itemsInRow = Math.min(maxCols, list.length - row * maxCols);
      const rowW = itemsInRow * cardW + (itemsInRow - 1) * gapX;
      const startX = 16 + padX + (innerW - rowW) / 2;
      nodes.push({
        task,
        x: startX + col * (cardW + gapX),
        y: cursorY + padTop + row * (cardH + gapY),
        w: cardW,
        h: cardH,
      });
    });

    cursorY += boxH + waveGap;
  }

  return { width: boxW + 32, height: cursorY, nodes, waves };
}

function SvgWorkDag({
  tasks,
  compact,
  focusId,
  selectedId,
  onHover,
  onSelect,
}: {
  readonly tasks: readonly WorkDagTask[];
  readonly compact: boolean;
  readonly focusId: string | null;
  readonly selectedId: string | null;
  readonly onHover: (id: string | null) => void;
  readonly onSelect: (id: string) => void;
}) {
  const { width, height, nodes, waves } = useMemo(() => layoutWorkDag(tasks, compact), [tasks, compact]);
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.task.id, n])), [nodes]);
  const activeId = focusId ?? selectedId;
  const { upstream, downstream } = useMemo(() => computeCones(tasks, activeId), [tasks, activeId]);

  return (
    <div className="h-full w-full overflow-auto bg-slate-50/70 p-2">
      <svg width={width} height={height} className="mx-auto block">
        <defs>
          <marker id="wd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#64748b" />
          </marker>
          <marker id="wd-arrow-up" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#059669" />
          </marker>
          <marker id="wd-arrow-down" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#2563eb" />
          </marker>
        </defs>

        {waves.map((w) => (
          <g key={w.id}>
            <rect x={w.x} y={w.y} width={w.w} height={w.h} rx={12} fill={w.bg} stroke={w.border} strokeWidth={1.5} />
            <rect x={w.x + 12} y={w.y + 9} width={30} height={19} rx={5} fill="#0f172a" />
            <text x={w.x + 27} y={w.y + 22} textAnchor="middle" fontSize={10} fontWeight={800} fill="#ffffff">
              {w.id}
            </text>
            <text x={w.x + 50} y={w.y + 22} fontSize={11.5} fontWeight={700} fill="#0f172a">
              {w.title}
            </text>
            <text x={w.x + w.w - 14} y={w.y + 22} textAnchor="end" fontSize={10} fontWeight={600} fill="#475569">
              {String(w.doneCount)}/{String(w.totalCount)} done
            </text>
          </g>
        ))}

        {/* Edges */}
        {nodes.flatMap((target) =>
          target.task.dependsOn.map((depId) => {
            const src = nodeMap.get(depId);
            if (src === undefined) return null;
            const x1 = src.x + src.w / 2;
            const y1 = src.y + src.h;
            const x2 = target.x + target.w / 2;
            const y2 = target.y;
            const midY = (y1 + y2) / 2;
            const d = `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(midY)}, ${String(x2)} ${String(midY)}, ${String(x2)} ${String(y2)}`;

            const isUp =
              activeId !== null &&
              ((target.task.id === activeId && upstream.has(depId)) ||
                (upstream.has(target.task.id) && upstream.has(depId)));
            const isDown =
              activeId !== null &&
              ((depId === activeId && downstream.has(target.task.id)) ||
                (downstream.has(depId) && downstream.has(target.task.id)));
            const dimmed = activeId !== null && !isUp && !isDown;

            return (
              <path
                key={`${depId}->${target.task.id}`}
                d={d}
                fill="none"
                stroke={isUp ? "#059669" : isDown ? "#2563eb" : "#94a3b8"}
                strokeWidth={isUp || isDown ? 2.2 : 1.4}
                opacity={dimmed ? 0.16 : 0.9}
                markerEnd={isUp ? "url(#wd-arrow-up)" : isDown ? "url(#wd-arrow-down)" : "url(#wd-arrow)"}
              />
            );
          }),
        )}

        {/* Task Nodes */}
        {nodes.map((n) => {
          const st = STATUS_STYLE[n.task.status];
          const isFocus = activeId === n.task.id;
          const isUp = upstream.has(n.task.id);
          const isDown = downstream.has(n.task.id);
          const dimmed = activeId !== null && !isFocus && !isUp && !isDown;

          return (
            <g
              key={n.task.id}
              opacity={dimmed ? 0.25 : 1}
              style={{ cursor: "pointer" }}
              onMouseEnter={() => {
                onHover(n.task.id);
              }}
              onMouseLeave={() => {
                onHover(null);
              }}
              onClick={() => {
                onSelect(n.task.id);
              }}
            >
              <rect
                x={n.x}
                y={n.y}
                width={n.w}
                height={n.h}
                rx={8}
                fill={st.fill}
                stroke={isFocus ? "#0f172a" : isUp ? "#059669" : isDown ? "#2563eb" : st.stroke}
                strokeWidth={isFocus ? 2.4 : isUp || isDown ? 2 : 1.4}
              />
              <text x={n.x + 10} y={n.y + 17} fontSize={10} fontWeight={800} fill="#0f172a">
                {n.task.id}
              </text>
              <text x={n.x + n.w - 10} y={n.y + 17} textAnchor="end" fontSize={9} fontWeight={700} fill={st.stroke}>
                {n.task.owner ?? st.label}
              </text>
              <foreignObject x={n.x + 8} y={n.y + 22} width={n.w - 16} height={n.h - 26}>
                <div className="line-clamp-2 text-[10.5px] leading-tight font-medium text-slate-800">
                  {n.task.title}
                </div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function LiveQueueColumn({
  tasks,
  selectedId,
  onSelect,
}: {
  readonly tasks: readonly WorkDagTask[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const doneCount = tasks.filter((t) => t.status === "done").length;
  const pct = Math.round((doneCount / Math.max(1, tasks.length)) * 100);
  const active = tasks.filter((t) => t.status === "active");
  const verifying = tasks.filter((t) => t.status === "verifying");
  const ready = tasks.filter((t) => t.status === "ready");
  const waiting = tasks.filter((t) => t.status === "waiting");
  const done = tasks.filter((t) => t.status === "done");
  const selected = tasks.find((t) => t.id === selectedId) ?? null;

  return (
    <aside className="flex h-full flex-col overflow-y-auto border-l border-slate-200 bg-white p-3 text-xs">
      <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
        <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
          <span>@waiter Run Progress</span>
          <span className="font-mono text-emerald-700">
            {String(doneCount)}/{String(tasks.length)} ({String(pct)}%)
          </span>
        </div>
        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
          <div className="h-full bg-emerald-500 transition-all" style={{ width: `${String(pct)}%` }} />
        </div>
      </div>

      {selected !== null ? (
        <div className="mb-3 rounded-lg border-2 border-slate-900 bg-slate-50 p-2.5">
          <div className="flex items-center justify-between gap-1">
            <span className="font-mono text-[11px] font-bold text-slate-900">{selected.id}</span>
            <span className={`rounded border px-1.5 py-0.25 text-[9.5px] font-bold ${STATUS_STYLE[selected.status].pill}`}>
              {selected.owner ?? STATUS_STYLE[selected.status].label}
            </span>
          </div>
          <div className="mt-1 text-xs font-semibold text-slate-900">{selected.title}</div>
          <p className="mt-1 text-[11px] text-slate-600">{selected.summary}</p>
          <div className="mt-1.5 font-mono text-[10px] text-slate-500">{selected.files.join(", ")}</div>
        </div>
      ) : null}

      <div className="space-y-3">
        {[
          { title: "Active Now", items: active, tone: "text-amber-700" },
          { title: "Verifying", items: verifying, tone: "text-sky-700" },
          { title: "Ready Next", items: ready, tone: "text-violet-700" },
          { title: "Waiting", items: waiting, tone: "text-slate-500" },
          { title: "Completed", items: done, tone: "text-emerald-700" },
        ].map((group) =>
          group.items.length === 0 ? null : (
            <div key={group.title}>
              <div className={`mb-1 text-[10px] font-bold tracking-wide uppercase ${group.tone}`}>
                {group.title} ({String(group.items.length)})
              </div>
              <div className="space-y-1">
                {group.items.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      onSelect(t.id);
                    }}
                    className={`flex w-full items-center justify-between rounded border px-2 py-1 text-left transition ${
                      selectedId === t.id
                        ? "border-slate-900 bg-slate-100"
                        : STATUS_STYLE[t.status].cardBorder
                    }`}
                  >
                    <span className="truncate font-medium text-slate-900">
                      <b className="mr-1 font-mono text-[10px]">{t.id}</b>
                      {t.title}
                    </span>
                    {t.owner !== null ? (
                      <span className="ml-1 shrink-0 font-mono text-[9.5px] text-slate-600">{t.owner}</span>
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ),
        )}
      </div>
    </aside>
  );
}

function ChatColumn({
  messages,
  highlightedTaskId,
  onSend,
  onSelectTask,
}: {
  readonly messages: readonly ProtoChatMessage[];
  readonly highlightedTaskId: string | null;
  readonly onSend: (text: string) => void;
  readonly onSelectTask: (id: string) => void;
}) {
  const [draft, setDraft] = useState("");
  function submit(): void {
    const trimmed = draft.trim();
    if (trimmed === "") return;
    onSend(trimmed);
    setDraft("");
  }

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {messages.map((m) => {
          const linked = m.linkedTaskId !== undefined && m.linkedTaskId === highlightedTaskId;
          return (
            <div
              key={m.seq}
              className={`rounded-lg border p-2.5 text-xs ${
                linked
                  ? "border-slate-900 bg-slate-50 ring-1 ring-slate-900/20"
                  : m.isBot
                    ? "border-emerald-200 bg-emerald-50/40"
                    : "border-slate-200 bg-white"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {m.isBot ? <Bot className="size-3.5 text-emerald-700" /> : null}
                  <span className="font-semibold text-slate-900">{m.author}</span>
                  <span className="text-[10px] text-slate-400">#{String(m.seq)}</span>
                  {m.mentionsWaiter ? (
                    <span className="rounded bg-amber-100 px-1.5 py-0.25 text-[10px] font-semibold text-amber-900">
                      @waiter
                    </span>
                  ) : null}
                </div>
                {m.linkedTaskId !== undefined ? (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectTask(m.linkedTaskId!);
                    }}
                    className="rounded border border-slate-300 bg-white px-1.5 py-0.25 font-mono text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    {m.linkedTaskId}
                  </button>
                ) : null}
              </div>
              <p className="mt-1 whitespace-pre-wrap text-slate-800">{m.text}</p>
            </div>
          );
        })}
      </div>
      <div className="border-t border-slate-200 p-2.5">
        <div className="flex gap-1.5">
          <input
            type="text"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                submit();
              }
            }}
            placeholder="Message thread... type @waiter to advance bot"
            className="flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs focus:border-slate-900 focus:outline-none"
          />
          <button
            type="button"
            onClick={submit}
            className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
          >
            <Send className="size-3" />
            Send
          </button>
        </div>
      </div>
    </div>
  );
}

function WaveMatrixView({
  tasks,
  focusId,
  selectedId,
  onHover,
  onSelect,
}: {
  readonly tasks: readonly WorkDagTask[];
  readonly focusId: string | null;
  readonly selectedId: string | null;
  readonly onHover: (id: string | null) => void;
  readonly onSelect: (id: string) => void;
}) {
  const activeId = focusId ?? selectedId;
  const { upstream, downstream } = useMemo(() => computeCones(tasks, activeId), [tasks, activeId]);

  return (
    <div className="h-full space-y-3 overflow-y-auto bg-slate-50/70 p-3">
      {WAVES.map((wave) => {
        const list = tasks.filter((t) => t.wave === wave.id);
        const doneCount = list.filter((t) => t.status === "done").length;
        return (
          <div key={wave.id} className="rounded-lg border border-slate-200 bg-white p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                  {wave.id}
                </span>
                <span className="text-xs font-bold text-slate-900">{wave.title}</span>
              </div>
              <span className="font-mono text-[10.5px] text-slate-500">
                {String(doneCount)}/{String(list.length)} done
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {list.map((t) => {
                const isFocus = activeId === t.id;
                const isUp = upstream.has(t.id);
                const isDown = downstream.has(t.id);
                const dimmed = activeId !== null && !isFocus && !isUp && !isDown;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onMouseEnter={() => {
                      onHover(t.id);
                    }}
                    onMouseLeave={() => {
                      onHover(null);
                    }}
                    onClick={() => {
                      onSelect(t.id);
                    }}
                    className={`rounded-md border p-2 text-left transition ${
                      isFocus
                        ? "border-2 border-slate-900 bg-white ring-2 ring-slate-900/15"
                        : isUp
                          ? "border-2 border-emerald-500 bg-emerald-50/60"
                          : isDown
                            ? "border-2 border-blue-500 bg-blue-50/60"
                            : STATUS_STYLE[t.status].cardBorder
                    } ${dimmed ? "opacity-30" : "opacity-100"}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-mono text-[10.5px] font-bold text-slate-900">{t.id}</span>
                      <span className={`rounded border px-1.5 py-0.25 text-[9.5px] font-bold ${STATUS_STYLE[t.status].pill}`}>
                        {t.owner ?? STATUS_STYLE[t.status].label}
                      </span>
                    </div>
                    <div className="mt-1 text-xs font-semibold text-slate-900">{t.title}</div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-500">
                      {t.dependsOn.length === 0 ? (
                        <span className="rounded bg-slate-100 px-1 py-0.25">root</span>
                      ) : (
                        t.dependsOn.map((dep) => (
                          <span key={dep} className="rounded bg-emerald-50 px-1 py-0.25 font-mono text-emerald-800">
                            needs {dep}
                          </span>
                        ))
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function WorkDagPrototype(): React.JSX.Element {
  const [variant, setVariant] = useState<ProtoVariant>(() => readVariant());
  const [tasks, setTasks] = useState<readonly WorkDagTask[]>(() => createInitialTasks());
  const [messages, setMessages] = useState<readonly ProtoChatMessage[]>(() => INITIAL_CHAT);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>("W1-1");
  const [hoveredTaskId, setHoveredTaskId] = useState<string | null>(null);
  const [tabA, setTabA] = useState<"chat" | "dag">("dag");
  const [tabC, setTabC] = useState<"chat" | "waves">("waves");
  const [autoPlay, setAutoPlay] = useState(false);

  const doneCount = tasks.filter((t) => t.status === "done").length;
  const activeCount = tasks.filter((t) => t.status === "active" || t.status === "verifying").length;
  const allDone = doneCount === tasks.length;

  function changeVariant(next: ProtoVariant): void {
    setVariant(next);
    writeVariant(next);
  }

  function advanceOnce(): void {
    setTasks((prevTasks) => {
      const nextSeq = messages.length + 1;
      const res = stepSimulation(prevTasks, nextSeq);
      if (res.message !== null) {
        setMessages((prevMsgs) => [...prevMsgs, { ...res.message!, seq: prevMsgs.length + 1 }]);
        if (res.message.linkedTaskId !== undefined) {
          setSelectedTaskId(res.message.linkedTaskId);
        }
      }
      return res.tasks;
    });
  }

  function resetSim(): void {
    setAutoPlay(false);
    setTasks(createInitialTasks());
    setMessages(INITIAL_CHAT);
    setSelectedTaskId("W1-1");
  }

  function handleSendChat(text: string): void {
    const mentionsWaiter = /(^|\s)@waiter\b/i.test(text);
    setMessages((prev) => [
      ...prev,
      { seq: prev.length + 1, author: "thong", isBot: false, text, mentionsWaiter },
    ]);
    if (mentionsWaiter) {
      setTimeout(() => {
        advanceOnce();
      }, 250);
    }
  }

  useEffect(() => {
    if (!autoPlay || allDone) {
      if (allDone && autoPlay) setAutoPlay(false);
      return;
    }
    const timer = window.setInterval(() => {
      advanceOnce();
    }, 1500);
    return () => {
      window.clearInterval(timer);
    };
  }, [autoPlay, allDone]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent): void {
      const t = e.target as HTMLElement | null;
      if (t !== null && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) {
        return;
      }
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const idx = VARIANTS.findIndex((v) => v.key === variant);
      const next = VARIANTS[(idx + (e.key === "ArrowRight" ? 1 : -1) + VARIANTS.length) % VARIANTS.length]!;
      changeVariant(next.key);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [variant]);

  const currentMeta = VARIANTS.find((v) => v.key === variant) ?? VARIANTS[0]!;

  return (
    <div className="flex h-screen flex-col bg-slate-100 text-slate-900">
      {/* Mock tkitchen board header + simulation controls */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex items-center gap-2.5">
          <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-bold text-white">tkitchen</span>
          <span className="text-sm font-semibold text-slate-800">Waiter Board</span>
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
            PROTOTYPE · Per-card @waiter Work DAG
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={allDone}
            onClick={advanceOnce}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
          >
            <Sparkles className="size-3.5 text-amber-600" />
            Step @waiter
          </button>
          <button
            type="button"
            disabled={allDone}
            onClick={() => {
              setAutoPlay((p) => !p);
            }}
            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
              autoPlay
                ? "bg-amber-600 text-white hover:bg-amber-700"
                : "bg-slate-900 text-white hover:bg-slate-700"
            } disabled:opacity-40`}
          >
            {autoPlay ? <Square className="size-3" /> : <Play className="size-3" />}
            {autoPlay ? "Pause" : "Auto-play"}
          </button>
          <button
            type="button"
            onClick={resetSim}
            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RotateCcw className="size-3" />
            Reset
          </button>
        </div>
      </header>

      {/* Main workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Background Kanban Board (hidden behind wide modal in Variant B) */}
        {variant !== "B" ? (
          <div className="grid min-w-0 flex-1 grid-cols-3 gap-3 overflow-auto p-4">
            {(["todo", "doing", "done"] as const).map((col) => (
              <div key={col} className="flex flex-col rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2 flex items-center justify-between text-xs font-bold tracking-wide text-slate-600 uppercase">
                  <span>{col}</span>
                  <span>{String(INITIAL_BOARD_CARDS.filter((c) => c.column === col).length)}</span>
                </div>
                <div className="space-y-2">
                  {INITIAL_BOARD_CARDS.filter((c) => c.column === col).map((card) => (
                    <div
                      key={card.id}
                      className={`rounded-lg border p-3 ${
                        card.hasRun
                          ? "border-2 border-slate-900 bg-white shadow-xs"
                          : "border-slate-200 bg-white"
                      }`}
                    >
                      <div className="text-xs font-semibold text-slate-900">{card.title}</div>
                      {card.hasRun ? (
                        <div className="mt-2 flex items-center gap-1.5 text-[10.5px]">
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-800">
                            <CheckCircle2 className="size-3" />
                            {String(doneCount)}/{String(tasks.length)} done
                          </span>
                          {activeCount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                              <Clock className="size-3" />
                              {String(activeCount)} live
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {/* Variant A: Narrow right drawer with Chat | Work DAG tabs */}
        {variant === "A" ? (
          <div className="flex w-[440px] shrink-0 flex-col border-l border-slate-200 bg-white shadow-lg">
            <div className="border-b border-slate-200 px-3 py-2.5">
              <div className="text-xs font-bold text-slate-900">Add @waiter live Work DAG inside card threads</div>
              <div className="mt-2 flex gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setTabA("chat");
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                    tabA === "chat" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <MessageSquare className="size-3.5" />
                  Chat ({String(messages.length)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTabA("dag");
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                    tabA === "dag" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <GitBranch className="size-3.5" />
                  Work DAG ({String(doneCount)}/{String(tasks.length)})
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1">
              {tabA === "chat" ? (
                <ChatColumn
                  messages={messages}
                  highlightedTaskId={selectedTaskId}
                  onSend={handleSendChat}
                  onSelectTask={(id) => {
                    setSelectedTaskId(id);
                    setTabA("dag");
                  }}
                />
              ) : (
                <div className="flex h-full flex-col">
                  <div className="min-h-0 flex-1">
                    <SvgWorkDag
                      tasks={tasks}
                      compact
                      focusId={hoveredTaskId}
                      selectedId={selectedTaskId}
                      onHover={setHoveredTaskId}
                      onSelect={setSelectedTaskId}
                    />
                  </div>
                  {selectedTaskId !== null ? (
                    <div className="border-t border-slate-200 bg-white p-2.5 text-xs">
                      {(() => {
                        const t = tasks.find((x) => x.id === selectedTaskId);
                        if (t === undefined) return null;
                        return (
                          <div>
                            <div className="flex items-center justify-between">
                              <span className="font-mono font-bold text-slate-900">
                                {t.id} · {t.title}
                              </span>
                              <span className={`rounded border px-1.5 py-0.25 text-[10px] font-bold ${STATUS_STYLE[t.status].pill}`}>
                                {t.owner ?? STATUS_STYLE[t.status].label}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] text-slate-600">{t.summary}</p>
                          </div>
                        );
                      })()}
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {/* Variant B: Wide 3-pane mission control (Chat | SVG Work DAG | Live Queue) */}
        {variant === "B" ? (
          <div className="flex min-h-0 flex-1">
            <div className="flex w-[340px] shrink-0 flex-col border-r border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-3 py-2 text-xs font-bold text-slate-800">
                Card Thread · card-1
              </div>
              <div className="min-h-0 flex-1">
                <ChatColumn
                  messages={messages}
                  highlightedTaskId={selectedTaskId}
                  onSend={handleSendChat}
                  onSelectTask={setSelectedTaskId}
                />
              </div>
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3 py-2 text-xs">
                <span className="font-bold text-slate-900">@waiter Live Work DAG</span>
                <span className="text-[11px] text-slate-500">
                  Hover any task to trace upstream (emerald) and downstream (blue)
                </span>
              </div>
              <div className="min-h-0 flex-1">
                <SvgWorkDag
                  tasks={tasks}
                  compact={false}
                  focusId={hoveredTaskId}
                  selectedId={selectedTaskId}
                  onHover={setHoveredTaskId}
                  onSelect={setSelectedTaskId}
                />
              </div>
            </div>
            <div className="w-[290px] shrink-0">
              <LiveQueueColumn tasks={tasks} selectedId={selectedTaskId} onSelect={setSelectedTaskId} />
            </div>
          </div>
        ) : null}

        {/* Variant C: Drawer with Wave Swimlanes (zero SVG wires) + Chat tab */}
        {variant === "C" ? (
          <div className="flex w-[520px] shrink-0 flex-col border-l border-slate-200 bg-white shadow-lg">
            <div className="border-b border-slate-200 px-3 py-2.5">
              <div className="text-xs font-bold text-slate-900">Add @waiter live Work DAG inside card threads</div>
              <div className="mt-2 flex gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setTabC("chat");
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                    tabC === "chat" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <MessageSquare className="size-3.5" />
                  Chat ({String(messages.length)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTabC("waves");
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold ${
                    tabC === "waves" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <Layers className="size-3.5" />
                  Waves ({String(doneCount)}/{String(tasks.length)})
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1">
              {tabC === "chat" ? (
                <ChatColumn
                  messages={messages}
                  highlightedTaskId={selectedTaskId}
                  onSend={handleSendChat}
                  onSelectTask={(id) => {
                    setSelectedTaskId(id);
                    setTabC("waves");
                  }}
                />
              ) : (
                <WaveMatrixView
                  tasks={tasks}
                  focusId={hoveredTaskId}
                  selectedId={selectedTaskId}
                  onHover={setHoveredTaskId}
                  onSelect={setSelectedTaskId}
                />
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* Floating bottom prototype switcher */}
      <div className="fixed bottom-3 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2 rounded-full border border-slate-700 bg-slate-900/95 px-3 py-1.5 text-xs text-white shadow-lg">
        <button
          type="button"
          onClick={() => {
            const idx = VARIANTS.findIndex((v) => v.key === variant);
            changeVariant(VARIANTS[(idx - 1 + VARIANTS.length) % VARIANTS.length]!.key);
          }}
          className="rounded-full px-2 py-0.5 font-bold text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          ←
        </button>
        <span className="min-w-[230px] text-center font-semibold">{currentMeta.label}</span>
        <button
          type="button"
          onClick={() => {
            const idx = VARIANTS.findIndex((v) => v.key === variant);
            changeVariant(VARIANTS[(idx + 1) % VARIANTS.length]!.key);
          }}
          className="rounded-full px-2 py-0.5 font-bold text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          →
        </button>
        <div className="ml-1 flex items-center gap-1 border-l border-slate-700 pl-2">
          {VARIANTS.map((v) => (
            <button
              key={v.key}
              type="button"
              onClick={() => {
                changeVariant(v.key);
              }}
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                v.key === variant ? "bg-emerald-500 text-slate-950" : "text-slate-300 hover:bg-slate-800"
              }`}
            >
              {v.key}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
