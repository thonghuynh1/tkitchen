from pathlib import Path
import sys
root = Path('C:/Hackathon/tkitchen-wt-antivac')
def replace(path, old, new):
    p = root / path
    data = p.read_bytes()
    newline = bytes([13,10]) if bytes([13,10]) in data else bytes([10])
    old = old.encode().replace(bytes([10]), newline)
    new = new.encode().replace(bytes([10]), newline)
    if data.count(old) != 1: raise RuntimeError(f'{path}: expected one guard, found {data.count(old)}')
    p.write_bytes(data.replace(old,new,1))
mode = sys.argv[1]
if mode == 'inv003-scoped':
    replace('modules/chat/lib/service.ts', '''  listEntries(viewer: Viewer, input: { cardId: CardId; afterSeq: number }): ListChatOutcome {
    const access = this.checkAccess(viewer, input.cardId);
    if (access !== "ok") return { ok: false, reason: access };''', '''  listEntries(viewer: Viewer, input: { cardId: CardId; afterSeq: number }): ListChatOutcome {
    const access = this.checkAccess(viewer, input.cardId);
    if (access === "not-found") return { ok: false, reason: access };''')
elif mode == 'inv001-route':
    replace('modules/board-http/lib/adapters/card-routes.ts', '''  live?.revokeCardAccess(outcome.card.id, outcome.removedUserIds);
  sendJson(res, STATUS_OK, { ok: true, removedUserId: outcome.removedUserId });''', '''  sendJson(res, STATUS_OK, { ok: true, removedUserId: outcome.removedUserId });''')
elif mode == 'inv002-sqlite':
    replace('modules/cards/lib/adapters/sqlite-store.ts', '''      const deleted = this.db.prepare("DELETE FROM card_members WHERE card_id = ? AND user_id = ?").run(cardId, userId);
      this.db
        .prepare("UPDATE card_invites SET revoked_at = ? WHERE card_id = ? AND revoked_at IS NULL")
        .run(revokedAt, cardId);
      return { removed: Number(deleted.changes) > 0 };''', '''      const deleted = this.db.prepare("DELETE FROM card_members WHERE card_id = ? AND user_id = ?").run(cardId, userId);
      return { removed: Number(deleted.changes) > 0 };''')
elif mode == 'inv004-sqlite':
    replace('modules/cards/lib/adapters/sqlite-store.ts', '''        .run(archivedAt, cardId);
      this.db.prepare("DELETE FROM card_members WHERE card_id = ? AND user_id != ?").run(cardId, ownerId);
      return { archived: true, removedUserIds };''', '''        .run(archivedAt, cardId);
      return { archived: true, removedUserIds };''')
else: raise RuntimeError('unknown mode')
print('Applied',mode)
