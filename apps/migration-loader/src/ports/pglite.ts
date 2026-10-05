// The test adapter of the loader port (#3022): PGlite 0.3.16 in process.
// COPY reads the lines from a Blob through PGlite's `/dev/blob` device, the
// same text format psql \copy streams in production. Errors keep the
// SQLSTATE and drop the message, which can quote a row.

import { PGlite, type PGliteInterface } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

import { PortError, quoteIdent, quoteTable, type LoaderPort, type PortErrorCode, type QualifiedTable } from "./types.ts";

export interface PglitePortOptions {
  /** A data directory for a persistent database; default in memory. */
  readonly dataDir?: string;
  /** An open database the caller owns (a PGlite or a clone of one); close() then leaves it open. */
  readonly db?: PGlite | PGliteInterface;
}

function sqlstateOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

const fail = (code: PortErrorCode, error: unknown): never => {
  throw new PortError(code, sqlstateOf(error));
};

export async function pglitePort(options: PglitePortOptions = {}): Promise<LoaderPort> {
  const owned = options.db === undefined;
  // pg_trgm backs a text index (plan §4), so a plan that needs it can
  // CREATE EXTENSION here as it does on Postgres.
  const extensions = { pg_trgm };
  const db: PGliteInterface =
    options.db ??
    (options.dataDir === undefined ? new PGlite({ extensions }) : new PGlite(options.dataDir, { extensions }));
  await db.waitReady;
  let closed = false;

  return {
    kind: "pglite",
    async exec(sql) {
      try {
        await db.exec(sql);
      } catch (error) {
        fail("exec-failed", error);
      }
    },
    async query(sql, params = []) {
      let rows: Record<string, unknown>[];
      try {
        rows = (await db.query<Record<string, unknown>>(sql, [...params])).rows;
      } catch (error) {
        return fail("query-failed", error);
      }
      return rows.map((row) => {
        const out: Record<string, string | null> = {};
        for (const [name, value] of Object.entries(row)) out[name] = value === null ? null : String(value);
        return out;
      });
    },
    async copyIn(table: QualifiedTable, columns, lines) {
      const parts: string[] = [];
      for await (const line of lines) parts.push(`${line}\n`);
      if (parts.length === 0) return 0;
      const sql = `COPY ${quoteTable(table)} (${columns.map(quoteIdent).join(", ")}) FROM '/dev/blob'`;
      try {
        const result = await db.query(sql, [], { blob: new Blob(parts) });
        if (typeof result.affectedRows !== "number") throw new PortError("copy-failed");
        return result.affectedRows;
      } catch (error) {
        if (error instanceof PortError) throw error;
        return fail("copy-failed", error);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      if (owned) await db.close();
    },
  };
}
