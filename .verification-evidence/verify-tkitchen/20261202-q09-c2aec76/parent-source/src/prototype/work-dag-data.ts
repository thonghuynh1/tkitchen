export type TaskId = string & { readonly taskIdBrand: "TaskId" };

function isTaskId(value: string): value is TaskId {
  return /^W\d+-\d+$/u.test(value);
}

export function taskId(raw: string): TaskId {
  if (!isTaskId(raw)) throw new Error(`task id is not well formed: ${raw}`);
  return raw;
}

export type TaskStatus = "waiting" | "ready" | "active" | "verifying" | "done" | "blocked";

export interface WorkDagTask {
  readonly id: TaskId;
  readonly wave: "W0" | "W1" | "W2";
  readonly waveTitle: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly owner: string | null;
  readonly dependsOn: readonly TaskId[];
  readonly files: readonly string[];
  readonly summary: string;
}

export interface ProtoChatPost {
  readonly seq: number;
  readonly author: string;
  readonly isBot: boolean;
  readonly text: string;
  readonly mentionsWaiter: boolean;
  readonly linkedTaskId?: TaskId;
}

export interface ProtoCard {
  readonly id: string;
  readonly title: string;
  readonly column: "todo" | "doing" | "done";
  readonly hasRun: boolean;
}

export const INITIAL_BOARD_CARDS: readonly ProtoCard[] = [
  { id: "card-1", title: "Add @waiter live Work DAG inside card threads", column: "doing", hasRun: true },
  { id: "card-2", title: "Notify when base branch moves on stacked PRs", column: "todo", hasRun: false },
  { id: "card-3", title: "Export board threads to aiNho trail", column: "todo", hasRun: false },
  { id: "card-4", title: "Close sharing revokes SSE streams", column: "done", hasRun: false },
];

export const INITIAL_CHAT: readonly ProtoChatPost[] = [
  {
    seq: 1,
    author: "thong",
    isBot: false,
    text: "Let's keep the kanban board clean. Each card owns its own chat thread, and once we ping @waiter, the bot spins up and executes a plan.",
    mentionsWaiter: false,
  },
  {
    seq: 2,
    author: "thong",
    isBot: false,
    text: "@waiter build the work-dag module, SSE broadcast frame, and card UI so we can watch waves unblock live.",
    mentionsWaiter: true,
  },
  {
    seq: 3,
    author: "waiter-bot",
    isBot: true,
    text: "Trigger accepted on board:card-1. Built a 9-task, 3-wave DAG (W0 Schema, W1 Backend + SSE, W2 UI + Tests). Starting W0 now.",
    mentionsWaiter: false,
    linkedTaskId: taskId("W0-1"),
  },
  {
    seq: 4,
    author: "waiter-bot",
    isBot: true,
    text: "W0 complete (W0-1, W0-2 verified & merged). Unblocked Wave 1: @worker-db on W1-1, @worker-sse on W1-2.",
    mentionsWaiter: false,
    linkedTaskId: taskId("W1-1"),
  },
];

export function createInitialTasks(): readonly WorkDagTask[] {
  return [
    {
      id: taskId("W0-1"),
      wave: "W0",
      waveTitle: "Foundation & Schema",
      title: "Define WorkDag contract & cycle guard",
      status: "done",
      owner: null,
      dependsOn: [],
      files: ["modules/work-dag/lib/contract.ts"],
      summary: "Branded TaskId, acyclic validation on write, derived Ready/Waiting state.",
    },
    {
      id: taskId("W0-2"),
      wave: "W0",
      waveTitle: "Foundation & Schema",
      title: "SQLite tables in board.db",
      status: "done",
      owner: null,
      dependsOn: [taskId("W0-1")],
      files: ["modules/work-dag/lib/adapters/sqlite-store.ts"],
      summary: "Persists card_work_runs and card_work_tasks with foreign key cascade.",
    },
    {
      id: taskId("W1-1"),
      wave: "W1",
      waveTitle: "Backend & Live SSE",
      title: "WorkDag service & status transitions",
      status: "verifying",
      owner: "@auditor",
      dependsOn: [taskId("W0-2")],
      files: ["modules/work-dag/lib/service.ts"],
      summary: "Auto-promotes Waiting -> Ready when all upstream tasks reach Done.",
    },
    {
      id: taskId("W1-2"),
      wave: "W1",
      waveTitle: "Backend & Live SSE",
      title: "Broadcast work_dag_updated over SSE",
      status: "active",
      owner: "@worker-sse",
      dependsOn: [taskId("W0-1")],
      files: ["modules/live/lib/contract.ts", "modules/board-http/lib/adapters/live-routes.ts"],
      summary: "Pushes lightweight task delta frames to card members on GET /v1/stream.",
    },
    {
      id: taskId("W1-3"),
      wave: "W1",
      waveTitle: "Backend & Live SSE",
      title: "Wire @waiter Trigger to spawn run",
      status: "active",
      owner: "@worker-bot",
      dependsOn: [taskId("W0-2")],
      files: ["modules/triggers/lib/waiter-station.ts"],
      summary: "Turns @waiter chat mentions into a tracked WorkDag run on board:<card>.",
    },
    {
      id: taskId("W2-1"),
      wave: "W2",
      waveTitle: "Board UI & Verification",
      title: "Render Work DAG & dependency cone",
      status: "waiting",
      owner: null,
      dependsOn: [taskId("W1-1"), taskId("W1-2")],
      files: ["src/components/card-work-dag.tsx"],
      summary: "Interactive wave DAG + hover upstream/downstream cone highlighting.",
    },
    {
      id: taskId("W2-2"),
      wave: "W2",
      waveTitle: "Board UI & Verification",
      title: "Add live progress pill on CardItem",
      status: "waiting",
      owner: null,
      dependsOn: [taskId("W1-2")],
      files: ["src/components/card-item.tsx"],
      summary: "Compact '3/9 · 2 active' badge on Kanban cards with an active run.",
    },
    {
      id: taskId("W2-3"),
      wave: "W2",
      waveTitle: "Board UI & Verification",
      title: "Link task nodes to @waiter chat replies",
      status: "waiting",
      owner: null,
      dependsOn: [taskId("W1-3"), taskId("W2-1")],
      files: ["src/components/card-chat-panel.tsx"],
      summary: "Clicking a task highlights its milestone message in the card chat.",
    },
    {
      id: taskId("W2-4"),
      wave: "W2",
      waveTitle: "Board UI & Verification",
      title: "End-to-end SSE & seam verification",
      status: "waiting",
      owner: null,
      dependsOn: [taskId("W2-1"), taskId("W2-2"), taskId("W2-3")],
      files: ["modules/board-http/tests/live-chat.test.ts"],
      summary: "Verifies full wave transition from @waiter ping to Done via npm run verify.",
    },
  ];
}

export function computeCones(
  tasks: readonly WorkDagTask[],
  focusId: TaskId | null,
): { readonly ancestors: ReadonlySet<TaskId>; readonly descendants: ReadonlySet<TaskId> } {
  const ancestors = new Set<TaskId>();
  const descendants = new Set<TaskId>();
  if (focusId === null) {
    return { ancestors, descendants };
  }
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const children = new Map<TaskId, TaskId[]>();
  for (const t of tasks) {
    for (const dep of t.dependsOn) {
      const list = children.get(dep) ?? [];
      list.push(t.id);
      children.set(dep, list);
    }
  }

  const upQ = [...(byId.get(focusId)?.dependsOn ?? [])];
  for (let cur = upQ.shift(); cur !== undefined; cur = upQ.shift()) {
    if (!ancestors.has(cur)) {
      ancestors.add(cur);
      for (const dep of byId.get(cur)?.dependsOn ?? []) {
        upQ.push(dep);
      }
    }
  }

  const downQ = [...(children.get(focusId) ?? [])];
  for (let cur = downQ.shift(); cur !== undefined; cur = downQ.shift()) {
    if (!descendants.has(cur)) {
      descendants.add(cur);
      for (const nxt of children.get(cur) ?? []) {
        downQ.push(nxt);
      }
    }
  }

  return { ancestors, descendants };
}

function recomputeReadiness(tasks: readonly WorkDagTask[]): readonly WorkDagTask[] {
  const doneIds = new Set(tasks.filter((t) => t.status === "done").map((t) => t.id));
  return tasks.map((t) => {
    if (t.status !== "waiting") {
      return t;
    }
    const allDepsDone = t.dependsOn.every((dep) => doneIds.has(dep));
    return allDepsDone ? { ...t, status: "ready" } : t;
  });
}

export function stepSimulation(
  tasks: readonly WorkDagTask[],
  nextSeq: number,
): { readonly tasks: readonly WorkDagTask[]; readonly post: ProtoChatPost | null } {
  const verifying = tasks.find((t) => t.status === "verifying");
  if (verifying !== undefined) {
    const updated = recomputeReadiness(
      tasks.map((t) => (t.id === verifying.id ? { ...t, status: "done", owner: null } : t)),
    );
    const newlyReady = updated.filter((t, i) => t.status === "ready" && tasks[i]?.status === "waiting");
    const suffix = newlyReady.length > 0 ? ` Unblocked: ${newlyReady.map((t) => t.id).join(", ")}.` : "";
    return {
      tasks: updated,
      post: {
        seq: nextSeq,
        author: "waiter-bot",
        isBot: true,
        text: `Verified and landed ${verifying.id} (${verifying.title}).${suffix}`,
        mentionsWaiter: false,
        linkedTaskId: verifying.id,
      },
    };
  }

  const active = tasks.find((t) => t.status === "active");
  if (active !== undefined) {
    const updated = tasks.map((t) =>
      t.id === active.id ? { ...t, status: "verifying" as const, owner: "@auditor" } : t,
    );
    return {
      tasks: updated,
      post: {
        seq: nextSeq,
        author: "waiter-bot",
        isBot: true,
        text: `${active.id} implementation complete. Handed to @auditor for verification.`,
        mentionsWaiter: false,
        linkedTaskId: active.id,
      },
    };
  }

  const ready = tasks.filter((t) => t.status === "ready").slice(0, 2);
  const [first] = ready;
  if (first !== undefined) {
    const pickedIds = new Set(ready.map((t) => t.id));
    const assignees = ["@worker-ui", "@worker-api"];
    let wIdx = 0;
    const updated = tasks.map((t) =>
      pickedIds.has(t.id)
        ? { ...t, status: "active" as const, owner: assignees[wIdx++ % assignees.length] ?? null }
        : t,
    );
    return {
      tasks: updated,
      post: {
        seq: nextSeq,
        author: "waiter-bot",
        isBot: true,
        text: `Started wave workers on ${ready.map((t) => t.id).join(" and ")}.`,
        mentionsWaiter: false,
        linkedTaskId: first.id,
      },
    };
  }

  return { tasks, post: null };
}
