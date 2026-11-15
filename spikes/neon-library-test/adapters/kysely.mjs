/** Kysely on a `pg` pool. Statements go in as raw SQL with parameters. */
import { CompiledQuery, Kysely, PostgresDialect } from "kysely";

export function create(pool) {
  const db = new Kysely({ dialect: new PostgresDialect({ pool }) });
  const runOn =
    (executor) =>
    async (text, params = []) =>
      (await executor.executeQuery(CompiledQuery.raw(text, params))).rows;
  return {
    name: "kysely",
    run: runOn(db),
    tx: (level, work) =>
      db
        .transaction()
        .setIsolationLevel(level)
        .execute((trx) => work({ run: runOn(trx) })),
    // Kysely hands the driver's error through unchanged.
    errorCode: (error) => error?.code,
    codePath: (error) => (error?.code ? "error.code" : "none"),
  };
}
