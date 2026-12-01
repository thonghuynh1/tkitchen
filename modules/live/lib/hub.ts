import type { CardId } from "../../cards/index.ts";
import type { SessionId, UserId } from "../../identities/index.ts";
import type { LiveFrameKind, LiveHandle, LiveHub } from "./contract.ts";

export function formatSseFrame(kind: LiveFrameKind, payload: unknown): string {
  return "event: " + kind + "\ndata: " + JSON.stringify(payload) + "\n\n";
}

function safeWrite(handle: LiveHandle, chunk: string): boolean {
  try {
    handle.write(chunk);
    return true;
  } catch {
    return false;
  }
}

function safeEnd(handle: LiveHandle): void {
  try {
    handle.end();
  } catch {
    return;
  }
}

interface HandleEntry {
  userId: UserId;
  sessionId: SessionId | null;
}

export class InMemoryLiveHub implements LiveHub {
  private readonly handlesByUser = new Map<UserId, Set<LiveHandle>>();
  private readonly handlesBySession = new Map<SessionId, Set<LiveHandle>>();
  private readonly entryByHandle = new Map<LiveHandle, HandleEntry>();

  private remove(handle: LiveHandle): void {
    const entry = this.entryByHandle.get(handle);
    if (entry === undefined) return;
    this.entryByHandle.delete(handle);
    const byUser = this.handlesByUser.get(entry.userId);
    if (byUser !== undefined) {
      byUser.delete(handle);
      if (byUser.size === 0) this.handlesByUser.delete(entry.userId);
    }
    if (entry.sessionId !== null) {
      const bySession = this.handlesBySession.get(entry.sessionId);
      if (bySession !== undefined) {
        bySession.delete(handle);
        if (bySession.size === 0) this.handlesBySession.delete(entry.sessionId);
      }
    }
  }

  register(userId: UserId, handle: LiveHandle, sessionId?: SessionId): () => void {
    this.entryByHandle.set(handle, { userId, sessionId: sessionId ?? null });
    let handles = this.handlesByUser.get(userId);
    if (handles === undefined) {
      handles = new Set<LiveHandle>();
      this.handlesByUser.set(userId, handles);
    }
    handles.add(handle);
    if (sessionId !== undefined) {
      let bySession = this.handlesBySession.get(sessionId);
      if (bySession === undefined) {
        bySession = new Set<LiveHandle>();
        this.handlesBySession.set(sessionId, bySession);
      }
      bySession.add(handle);
    }
    return () => {
      this.remove(handle);
    };
  }

  closeSession(sessionId: SessionId): void {
    const handles = this.handlesBySession.get(sessionId);
    if (handles === undefined) return;
    const toEnd = [...handles];
    for (const handle of toEnd) this.remove(handle);
    for (const handle of toEnd) safeEnd(handle);
  }

  broadcast(userIds: readonly UserId[], kind: LiveFrameKind, payload: unknown): void {
    const frame = formatSseFrame(kind, payload);
    const recipients = new Set<UserId>(userIds);
    for (const userId of recipients) {
      const handles = this.handlesByUser.get(userId);
      if (handles === undefined) continue;
      for (const handle of [...handles]) {
        if (!safeWrite(handle, frame)) {
          this.remove(handle);
          safeEnd(handle);
        }
      }
    }
  }

  revokeCardAccess(cardId: CardId, removedUserIds: readonly UserId[]): void {
    const frame = formatSseFrame("card_removed", { cardId });
    const recipients = new Set<UserId>(removedUserIds);
    for (const userId of recipients) {
      const handles = this.handlesByUser.get(userId);
      if (handles === undefined) continue;
      const toEnd = [...handles];
      for (const handle of toEnd) this.remove(handle);
      for (const handle of toEnd) {
        safeWrite(handle, frame);
        safeEnd(handle);
      }
    }
  }

  closeAll(): void {
    const allHandles = [...this.entryByHandle.keys()];
    this.handlesByUser.clear();
    this.handlesBySession.clear();
    this.entryByHandle.clear();
    for (const handle of allHandles) safeEnd(handle);
  }

  connectionCount(userId?: UserId): number {
    if (userId !== undefined) return this.handlesByUser.get(userId)?.size ?? 0;
    let total = 0;
    for (const handles of this.handlesByUser.values()) total += handles.size;
    return total;
  }
}
