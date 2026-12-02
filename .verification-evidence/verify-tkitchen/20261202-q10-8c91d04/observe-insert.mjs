import { appendFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql) {
  const stmt = prepare.call(this, sql);
  if (sql.startsWith("INSERT OR IGNORE INTO event ")) {
    const run = stmt.run.bind(stmt);
    const log = (kind, id, extra) => appendFileSync(process.env.Q10_INSERT_LOG,
      JSON.stringify({ at: Date.now(), kind, id, ...extra }) + "\n");
    stmt.run = (id, ...args) => {
      log("insert-start", id);
      let result;
      try { result = run(id, ...args); }
      catch (error) { log("insert-error", id, { error: error.message }); throw error; }
      log("insert-ok", id, { changes: result.changes });
      if (process.env.Q10_EXIT_AFTER_INSERT === "1") process.exit(86);
      return result;
    };
  }
  return stmt;
};
