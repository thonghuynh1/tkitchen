import { writeFileSync } from "node:fs";
import { JudgeWorld } from "./judge-runner.ts";
import type { JudgeModelState, JudgeTraceStep } from "./judge-runner.ts";

export async function runJudgeTraceScenario(): Promise<JudgeTraceStep[]> {
  const world = new JudgeWorld(7, null, null);
  const trace: JudgeTraceStep[] = [];
  const snap = (awake: boolean, replyDue: boolean, timerArmed = false): JudgeModelState =>
    world.modelState({ awake, replyDue, timerArmed });
  try {
    await world.router?.start();
    trace.push({ action: null, state: snap(false, false) });
    world.postPing("@waiter first question");
    trace.push({ action: "pingArrives0", state: snap(true, false) });
    await world.pumpSteps(30);
    trace.push({ action: "routerStartsSession", state: snap(false, false) });
    world.busyOn = true;
    world.runner.release();
    for (let i = 0; i < 60 && snap(true, true).answer[0] !== "judged"; i += 1) await world.pumpSteps(1);
    const decided = snap(true, true);
    trace.push({ action: "judgeDecides", state: decided });
    trace.push({ action: "outboxBusy", state: snap(true, false, true) });
    world.busyOn = false;
    world.traceMarkBusy = true;
    trace.push({ action: "outboxTimerFires", state: decided });
    for (let i = 0; i < 80 && snap(true, true).replies[0] !== 1; i += 1) await world.pumpOnce();
    trace.push({ action: "outboxPosts", state: snap(true, true) });
    for (let i = 0; i < 80 && !(snap(true, true).sessions[0]?.posted ?? false); i += 1) await world.pumpOnce();
    trace.push({ action: "outboxMarks", state: snap(true, true) });
    world.runner.armHold();
    world.postPing("@waiter second question");
    trace.push({ action: "pingArrives1", state: snap(true, true) });
    for (let i = 0; i < 80 && snap(false, true).sessions.length !== 2; i += 1) await world.pumpOnce();
    trace.push({ action: "routerStartsSession", state: snap(false, true) });
    world.busyOn = true;
    world.runner.release();
    for (let i = 0; i < 60 && snap(true, true).answer[1] !== "judged"; i += 1) await world.pumpSteps(1);
    const decidedSecond = snap(true, true);
    trace.push({ action: "judgeDecides", state: decidedSecond });
    trace.push({ action: "outboxBusy", state: snap(true, false, true) });
    world.busyOn = false;
    world.traceMarkBusy = true;
    trace.push({ action: "outboxTimerFires", state: decidedSecond });
    for (let i = 0; i < 80 && snap(true, true).replies[1] !== 1; i += 1) await world.pumpOnce();
    trace.push({ action: "outboxPosts", state: snap(true, true) });
    for (let i = 0; i < 80 && !(snap(true, true).sessions[1]?.posted ?? false); i += 1) await world.pumpOnce();
    trace.push({ action: "outboxMarks", state: snap(true, true) });
    trace.push({ action: "routerIdle", state: snap(false, true) });
    return trace;
  } finally {
    world.cleanup();
  }
}

export async function runJudgeFaultTraceScenario(kind: "deadline" | "failure"): Promise<JudgeTraceStep[]> {
  const world = new JudgeWorld(7);
  const trace: JudgeTraceStep[] = [];
  const emit = (action: string | null, awake: boolean, replyDue = false, timerArmed = false): void => {
    trace.push({ action, state: world.modelState({ awake, replyDue, timerArmed }) });
  };
  const arrive = async (slot: number): Promise<void> => {
    world.postPing("@waiter question " + String(slot));
    emit("pingArrives" + String(slot), true);
    await world.pumpSteps(25);
    emit("routerStartsSession", false);
  };
  const expire = async (): Promise<void> => {
    world.elapseDeadline();
    emit("deadlinePasses", false);
    world.fireDeadlines();
    await world.flush();
    emit("deadlineFires", true);
  };
  try {
    await world.router?.start();
    emit(null, false);
    if (kind === "deadline") {
      await arrive(0);
      await expire();
      world.runner.release();
      await world.flush();
      emit("lateDecide", true);
      await world.retry(0);
      emit("memberRetries0", true);
      world.runner.armHold();
      await world.pumpSteps(25);
      emit("routerStartsSession", false);
      world.busyOn = true;
      world.runner.release();
      await world.flush();
      emit("judgeDecides", true, true);
      emit("outboxBusy", true, false, true);
      world.archive();
      emit("ownerArchivesCard", true, false, true);
      world.busyOn = false;
      emit("outboxTimerFires", true, true);
      await world.pumpUntilSettled();
      emit("outboxSuppresses", true, true);
      emit("routerIdle", false, true);
    } else {
      world.postPing("@waiter first question");
      emit("pingArrives0", true);
      world.postPing("@waiter second question");
      emit("pingArrives1", true);
      await world.pumpSteps(25);
      emit("routerStartsSession", false);
      world.runner.fault = "no-decide";
      world.runner.release();
      await world.flush();
      emit("judgeFails", true);
      await world.retry(1);
      emit("memberRetries1", true);
      world.runner.armHold();
      await world.pumpSteps(25);
      emit("routerStartsSession", false);
      await expire();
      world.runner.fault = "aborted";
      world.runner.release();
      await world.flush();
      emit("lateSessionEnds", true);
      emit("routerIdle", false);
    }
    return trace;
  } finally {
    world.cleanup();
  }
}

export async function runJudgeRestartTraceScenario(): Promise<JudgeTraceStep[]> {
  const world = new JudgeWorld(7);
  const trace: JudgeTraceStep[] = [];
  const emit = (action: string | null, awake: boolean, replyDue: boolean, crashes = 0, up = true): void => {
    trace.push({ action, state: world.modelState({ awake, replyDue, crashes, up }) });
  };
  try {
    await world.router?.start();
    emit(null, false, false);
    world.postPing("@waiter first question");
    emit("pingArrives0", true, false);
    await world.pumpSteps(25);
    emit("routerStartsSession", false, false);
    world.runner.fault = "error";
    await world.restartAfterStop((action) => {
      const up = action === "boardStarts";
      if (up) world.runner.armHold();
      emit(action, up, up, 1, up);
    });
    emit("routerStartsSession", false, true, 1);
    world.runner.release();
    await world.flush();
    emit("judgeFails", true, true, 1);
    world.postPing("@waiter capped question");
    emit("pingArrives1", true, true, 1);
    await world.pumpUntilSettled();
    emit("routerCapReached", false, true, 1);
    return trace;
  } finally {
    world.cleanup();
  }
}

export function writeJudgeTraceJsonl(path: string, trace: JudgeTraceStep[]): void {
  const lines = trace.map((step) =>
    JSON.stringify({
      action: step.action,
      state: { ...step.state, replyDue: undefined, outboxDue: step.state.replyDue },
    }),
  );
  writeFileSync(path, lines.join("\n") + "\n", "utf8");
}
