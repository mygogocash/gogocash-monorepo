/** Drizzle on a `pg` pool. Statements go in as raw SQL with parameters. */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";

/** `SELECT $1, $2` with its values, as Drizzle's own SQL object. */
function toSql(text, params) {
  // No values: the text goes as it is. `PREPARE ... AS SELECT $1` names its
  // own parameter and must not get a bound one.
  if (params.length === 0) return sql.raw(text);
  const chunks = [];
  let last = 0;
  for (const match of text.matchAll(/\$(\d+)/g)) {
    chunks.push(sql.raw(text.slice(last, match.index)));
    chunks.push(sql.param(params[Number(match[1]) - 1]));
    last = match.index + match[0].length;
  }
  chunks.push(sql.raw(text.slice(last)));
  return sql.join(chunks);
}

export function create(pool) {
  const db = drizzle({ client: pool });
  const runOn =
    (executor) =>
    async (text, params = []) =>
      (await executor.execute(toSql(text, params))).rows;
  return {
    name: "drizzle",
    run: runOn(db),
    tx: (level, work) =>
      db.transaction((trx) => work({ run: runOn(trx) }), {
        isolationLevel: level,
      }),
    // Drizzle wraps the driver's error: the SQLSTATE is on `cause`.
    errorCode: (error) => error?.code ?? error?.cause?.code,
    codePath: (error) =>
      error?.code
        ? "error.code"
        : error?.cause?.code
          ? "error.cause.code"
          : "none",
  };
}
