from pathlib import Path
import sys
root = Path('C:/Hackathon/tkitchen-wt-antivac')
def replace(path, old, new):
    p = root / path
    data = p.read_bytes()
    newline = bytes([13, 10]) if bytes([13, 10]) in data else bytes([10])
    old = old.encode().replace(bytes([10]), newline)
    new = new.encode().replace(bytes([10]), newline)
    if data.count(old) != 1: raise RuntimeError(f'{path}: expected one guard, found {data.count(old)}')
    p.write_bytes(data.replace(old, new, 1))
mode = sys.argv[1]
if mode == 'inv001-owner':
    replace('modules/cards/lib/service.ts', '''  createCard(viewer: Viewer, input: { title: string }): CreateCardOutcome {
    if (!viewer.isOwner) return { ok: false, reason: "forbidden" };''', '''  createCard(viewer: Viewer, input: { title: string }): CreateCardOutcome {''')
elif mode == 'inv001-stream':
    replace('modules/live/lib/hub.ts', '''  revokeCardAccess(cardId: CardId, removedUserIds: readonly UserId[]): void {
    const frame''', '''  revokeCardAccess(cardId: CardId, removedUserIds: readonly UserId[]): void {
    return;
    const frame''')
elif mode == 'inv002':
    replace('sim/doubles/sim-board-stores.ts', '''    const removed = members !== undefined && members.delete(userId);
    this.revokeActiveInvites(cardId, revokedAt);
    return { removed };''', '''    const removed = members !== undefined && members.delete(userId);
    return { removed };''')
    replace('modules/cards/lib/adapters/sqlite-store.ts', '''      const deleted = this.db.prepare("DELETE FROM card_members WHERE card_id = ? AND user_id = ?").run(cardId, userId);
      this.db
        .prepare("UPDATE card_invites SET revoked_at = ? WHERE card_id = ? AND revoked_at IS NULL")
        .run(revokedAt, cardId);
      return { removed: Number(deleted.changes) > 0 };''', '''      const deleted = this.db.prepare("DELETE FROM card_members WHERE card_id = ? AND user_id = ?").run(cardId, userId);
      return { removed: Number(deleted.changes) > 0 };''')
elif mode == 'inv003':
    replace('modules/chat/lib/service.ts', '''  listEntries(viewer: Viewer, input: { cardId: CardId; afterSeq: number }): ListChatOutcome {
    const access = this.checkAccess(viewer, input.cardId);
    if (access !== "ok") return { ok: false, reason: access };''', '''  listEntries(viewer: Viewer, input: { cardId: CardId; afterSeq: number }): ListChatOutcome {''')
elif mode == 'inv004':
    replace('sim/doubles/sim-board-stores.ts', '''    const closed = this.closeSharing(cardId, archivedAt);
    return { archived: true, removedUserIds: closed.removedUserIds };''', '''    this.revokeActiveInvites(cardId, archivedAt);
    const removedUserIds = this.listMemberIds(cardId).filter((userId) => userId !== card.ownerId);
    return { archived: true, removedUserIds };''')
    replace('modules/cards/lib/adapters/sqlite-store.ts', '''        .run(archivedAt, cardId);
      this.db.prepare("DELETE FROM card_members WHERE card_id = ? AND user_id != ?").run(cardId, ownerId);
      return { archived: true, removedUserIds };''', '''        .run(archivedAt, cardId);
      return { archived: true, removedUserIds };''')
elif mode == 'prg001':
    replace('modules/chat/lib/service.ts', '''    return { ok: true, entries: this.store.listEntriesAfter(input.cardId, input.afterSeq) };''', '''    return { ok: true, entries: [] };''')
else: raise RuntimeError('unknown mode')
print('Applied', mode)
