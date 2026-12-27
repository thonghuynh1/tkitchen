import {
  VALID_COLUMNS,
  checkAuth,
  cleanText,
  randomShortId,
  readField,
  readGroupKey,
  resolveColumn,
  respondFabric,
  routeSessionPath,
  waiterFlagsFor,
  wireChatRow,
} from "./board-helpers.js";
import { DurableObject } from "cloudflare:workers";

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const ZERO = 0;
const ONE = 1;
const RADIX = 10;
const EDITION = "v1-board";
const COLUMN_ROUTE = /^\/v1\/cards\/(?<cardKey>[^/]+)\/column$/u;
const CHAT_ROUTE = /^\/v1\/cards\/(?<cardKey>[^/]+)\/messages$/u;
const CARD_ROUTE = /^\/v1\/cards\/(?<cardKey>[^/]+)$/u;

class App extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, title TEXT NOT NULL, column_name TEXT NOT NULL CHECK (column_name IN ('todo', 'doing', 'done')), owner_id TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT)",
      );
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS card_members (card_id TEXT NOT NULL REFERENCES cards(id), user_id TEXT NOT NULL, login TEXT NOT NULL DEFAULT 'owner', joined_at TEXT NOT NULL, PRIMARY KEY (card_id, user_id))",
      );
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS chat_messages (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES cards(id), seq INTEGER NOT NULL, parent_id TEXT, author_id TEXT NOT NULL, author_login TEXT NOT NULL, text TEXT NOT NULL, mentions_waiter INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, waiter_status TEXT, waiter_rev INTEGER NOT NULL DEFAULT 0)",
      );
    });
  }

  #hydrateCard(row) {
    const members = this.ctx.storage.sql
      .exec("SELECT user_id, login FROM card_members WHERE card_id = ?", row.id)
      .toArray()
      .map((member) => ({ id: member.user_id, login: member.login }));
    return {
      column: row.column_name,
      createdAt: row.created_at,
      id: row.id,
      memberIds: members.map((member) => member.id),
      members,
      ownerId: row.owner_id,
      title: row.title,
      updatedAt: row.updated_at,
    };
  }

  #listCards() {
    const rows = this.ctx.storage.sql
      .exec("SELECT * FROM cards WHERE archived_at IS NULL ORDER BY created_at DESC")
      .toArray();
    return Response.json({ cards: rows.map((row) => this.#hydrateCard(row)), ok: true });
  }

  async #createCard(request, user) {
    const body = await request.json().catch(() => ({}));
    const title = cleanText(readField(body, "title"));
    if (title === "") {
      return Response.json({ error: "title is required", ok: false }, { status: HTTP_BAD_REQUEST });
    }
    const cardKey = randomShortId("card");
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO cards (id, title, column_name, owner_id, created_at, updated_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
      cardKey,
      title,
      resolveColumn(readField(body, "column")),
      user.id,
      now,
      now,
    );
    this.ctx.storage.sql.exec(
      "INSERT INTO card_members (card_id, user_id, login, joined_at) VALUES (?, ?, ?, ?)",
      cardKey,
      user.id,
      user.login,
      now,
    );
    const row = this.ctx.storage.sql.exec("SELECT * FROM cards WHERE id = ?", cardKey).one();
    return Response.json({ card: this.#hydrateCard(row), ok: true }, { status: HTTP_CREATED });
  }

  async #moveCard(cardKey, request) {
    const body = await request.json().catch(() => ({}));
    const nextCol = readField(body, "column");
    if (!VALID_COLUMNS.has(nextCol)) {
      return Response.json({ error: "invalid column", ok: false }, { status: HTTP_BAD_REQUEST });
    }
    const existing = this.ctx.storage.sql
      .exec("SELECT id FROM cards WHERE id = ? AND archived_at IS NULL", cardKey)
      .toArray();
    if (existing.length === ZERO) {
      return Response.json({ error: "card not found", ok: false }, { status: HTTP_NOT_FOUND });
    }
    this.ctx.storage.sql.exec(
      "UPDATE cards SET column_name = ?, updated_at = ? WHERE id = ?",
      nextCol,
      new Date().toISOString(),
      cardKey,
    );
    const row = this.ctx.storage.sql.exec("SELECT * FROM cards WHERE id = ?", cardKey).one();
    return Response.json({ card: this.#hydrateCard(row), ok: true });
  }

  #listChatEntries(cardKey, url) {
    const after = Number.parseInt(url.searchParams.get("after") ?? "0", RADIX) || ZERO;
    const rows = this.ctx.storage.sql
      .exec("SELECT * FROM chat_messages WHERE card_id = ? AND seq > ? ORDER BY seq ASC", cardKey, after)
      .toArray();
    return Response.json({ messages: rows.map((row) => wireChatRow(row)), ok: true });
  }

  #insertChatRow(cardKey, entry, user) {
    const maxSeq = this.ctx.storage.sql
      .exec("SELECT COALESCE(MAX(seq), 0) AS m FROM chat_messages WHERE card_id = ?", cardKey)
      .one().m;
    const msgKey = randomShortId("msg");
    const waiter = waiterFlagsFor(entry.text);
    this.ctx.storage.sql.exec(
      "INSERT INTO chat_messages (id, card_id, seq, parent_id, author_id, author_login, text, mentions_waiter, created_at, waiter_status, waiter_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      msgKey,
      cardKey,
      Number(maxSeq) + ONE,
      entry.replyToKey,
      user.id,
      user.login,
      entry.text,
      waiter.flag,
      new Date().toISOString(),
      waiter.status,
      waiter.flag,
    );
    return this.ctx.storage.sql.exec("SELECT * FROM chat_messages WHERE id = ?", msgKey).one();
  }

  async #postChatEntry(cardKey, request, user) {
    const body = await request.json().catch(() => ({}));
    const text = cleanText(readField(body, "text"));
    if (text === "") {
      return Response.json({ error: "text is required", ok: false }, { status: HTTP_BAD_REQUEST });
    }
    const rawReply = readField(body, "parentId");
    let replyToKey = null;
    if (typeof rawReply === "string") {
      replyToKey = rawReply;
    }
    return Response.json(
      { message: wireChatRow(this.#insertChatRow(cardKey, { replyToKey, text }, user)), ok: true },
      { status: HTTP_CREATED },
    );
  }

  #archiveCard(cardKey) {
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec("UPDATE cards SET archived_at = ?, updated_at = ? WHERE id = ?", now, now, cardKey);
    return Response.json({ archivedAt: now, ok: true, removedUserIds: [] });
  }

  async #routeChatPath(ctx) {
    if (ctx.request.method === "GET") {
      return this.#listChatEntries(ctx.cardKey, ctx.url);
    }
    if (ctx.request.method === "POST") {
      return this.#postChatEntry(ctx.cardKey, ctx.request, ctx.user);
    }
    return null;
  }

  async #routeCardMutation(request, pathname) {
    const colKey = readGroupKey(COLUMN_ROUTE, pathname);
    if (colKey !== null && request.method === "PATCH") {
      return this.#moveCard(colKey, request);
    }
    const delKey = readGroupKey(CARD_ROUTE, pathname);
    if (delKey !== null && request.method === "DELETE") {
      return this.#archiveCard(delKey);
    }
    return null;
  }

  async #routeCardItem(request, url, user) {
    const chatKey = readGroupKey(CHAT_ROUTE, url.pathname);
    if (chatKey !== null) {
      return this.#routeChatPath({ cardKey: chatKey, request, url, user });
    }
    return this.#routeCardMutation(request, url.pathname);
  }

  async #routeCardsEndpoint(request, user) {
    if (request.method === "GET") {
      return this.#listCards();
    }
    if (request.method === "POST") {
      return this.#createCard(request, user);
    }
    return null;
  }

  async #routeCollection(request, url, user) {
    if (request.method === "GET") {
      const sesRes = routeSessionPath(url.pathname, user);
      if (sesRes !== null) {
        return sesRes;
      }
    }
    if (url.pathname === "/v1/cards") {
      return this.#routeCardsEndpoint(request, user);
    }
    return null;
  }

  async #routeV1(request, url) {
    const auth = checkAuth(request, this.env);
    if (!auth.ok) {
      return Response.json({ error: "unauthorized", ok: false }, { status: HTTP_UNAUTHORIZED });
    }
    const colRes = await this.#routeCollection(request, url, auth.user);
    if (colRes !== null) {
      return colRes;
    }
    const itemRes = await this.#routeCardItem(request, url, auth.user);
    return itemRes ?? Response.json({ error: "not found", ok: false }, { status: HTTP_NOT_FOUND });
  }

  #routeChecks(request, pathname) {
    if (pathname === "/_check/works") {
      const count = this.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM cards").one().c;
      return Response.json({ app: "tkitchen-board", cards: count, edition: EDITION, ok: true }, { status: HTTP_OK });
    }
    if (pathname === "/_check/closed") {
      if (checkAuth(request, this.env).ok) {
        return Response.json({ ok: true });
      }
      return Response.json({ error: "unauthorized", ok: false }, { status: HTTP_UNAUTHORIZED });
    }
    return null;
  }

  #routePublic(request, url) {
    if (url.pathname === "/_fabric") {
      return respondFabric({ edition: EDITION, env: this.env, request, url });
    }
    if (url.pathname === "/v1/health" && request.method === "GET") {
      const cards = this.ctx.storage.sql.exec("SELECT COUNT(*) AS c FROM cards WHERE archived_at IS NULL").one().c;
      return Response.json({
        cards,
        edition: EDITION,
        ok: true,
        service: "tkitchen-board",
        storage: "dynamic-facet-sqlite",
      });
    }
    return null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const checkRes = this.#routeChecks(request, url.pathname);
    if (checkRes !== null) {
      return checkRes;
    }
    const pubRes = this.#routePublic(request, url);
    if (pubRes !== null) {
      return pubRes;
    }
    if (url.pathname.startsWith("/v1/")) {
      return this.#routeV1(request, url);
    }
    return Response.json({ error: "not found", ok: false, pathname: url.pathname }, { status: HTTP_NOT_FOUND });
  }
}

export { App };
