import { useMemo } from "react";
import { computeCones } from "./work-dag-data";
import type { TaskId, TaskStatus, WorkDagTask } from "./work-dag-data";

export const STATUS_STYLE: Record<
  TaskStatus,
  {
    readonly label: string;
    readonly pill: string;
    readonly cardBorder: string;
    readonly fill: string;
    readonly stroke: string;
  }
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

export const WAVES: readonly {
  readonly id: "W0" | "W1" | "W2";
  readonly title: string;
  readonly bg: string;
  readonly border: string;
}[] = [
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

function layoutWorkDag(
  tasks: readonly WorkDagTask[],
  compact: boolean,
): {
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

export function SvgWorkDag({
  tasks,
  compact,
  focusId,
  selectedId,
  onHover,
  onSelect,
}: {
  readonly tasks: readonly WorkDagTask[];
  readonly compact: boolean;
  readonly focusId: TaskId | null;
  readonly selectedId: TaskId | null;
  readonly onHover: (id: TaskId | null) => void;
  readonly onSelect: (id: TaskId) => void;
}) {
  const { width, height, nodes, waves } = useMemo(() => layoutWorkDag(tasks, compact), [tasks, compact]);
  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.task.id, n])), [nodes]);
  const activeId = focusId ?? selectedId;
  const { ancestors, descendants } = useMemo(() => computeCones(tasks, activeId), [tasks, activeId]);

  return (
    <div className="h-full w-full overflow-auto bg-slate-50/70 p-2">
      <svg width={width} height={height} className="mx-auto block">
        <defs>
          <marker id="wd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#64748b" />
          </marker>
          <marker
            id="wd-arrow-up"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#059669" />
          </marker>
          <marker
            id="wd-arrow-down"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto"
          >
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

        {nodes.flatMap((child) =>
          child.task.dependsOn.map((depId) => {
            const src = nodeMap.get(depId);
            if (src === undefined) return null;
            const x1 = src.x + src.w / 2;
            const y1 = src.y + src.h;
            const x2 = child.x + child.w / 2;
            const y2 = child.y;
            const midY = (y1 + y2) / 2;
            const d = `M ${String(x1)} ${String(y1)} C ${String(x1)} ${String(midY)}, ${String(x2)} ${String(midY)}, ${String(x2)} ${String(y2)}`;

            const isUp =
              activeId !== null &&
              ((child.task.id === activeId && ancestors.has(depId)) ||
                (ancestors.has(child.task.id) && ancestors.has(depId)));
            const isDown =
              activeId !== null &&
              ((depId === activeId && descendants.has(child.task.id)) ||
                (descendants.has(depId) && descendants.has(child.task.id)));
            const dimmed = activeId !== null && !isUp && !isDown;

            return (
              <path
                key={`${depId}->${child.task.id}`}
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

        {nodes.map((n) => {
          const st = STATUS_STYLE[n.task.status];
          const isFocus = activeId === n.task.id;
          const isUp = ancestors.has(n.task.id);
          const isDown = descendants.has(n.task.id);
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
