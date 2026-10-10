/**
 * The one database surface a handler sees. pg's Client (through Hyperdrive)
 * and PGlite (in tests) both fit it, so a handler never knows which.
 */
export type SqlParam = string | number | boolean | Date | null | readonly string[];

export interface SqlClient {
  query<Row extends Record<string, unknown>>(
    text: string,
    params?: readonly SqlParam[],
  ): Promise<{ readonly rows: Row[] }>;
}

/** The part of pg's Client (pg 8.22.0) a lazy SqlClient needs. */
export interface PgConnection {
  connect(): Promise<unknown>;
  query(text: string, values: unknown[]): Promise<{ rows: unknown[] }>;
  end?(): Promise<unknown>;
}

/**
 * A SqlClient that connects on its first query and reuses that one attempt.
 * A refused, dropped or timed-out connection then rejects inside the route,
 * which answers SanitisedExceptionFilter's 500 envelope, as Nest does when
 * Mongoose's buffered query fails; an answer that needs no query never
 * connects. end() closes only a client it connected.
 */
export function lazySqlClient(client: PgConnection): SqlClient & { end(): Promise<void> } {
  let connected: Promise<void> | undefined;
  let open = false;
  return {
    async query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
      connected ??= client.connect().then(() => {
        open = true;
      });
      await connected;
      const result = await client.query(text, params === undefined ? [] : [...params]);
      return { rows: result.rows as Row[] };
    },
    async end() {
      // A failed connect holds no socket. On workerd, end() after one never
      // settles (pg-cloudflare emits no 'end'), so the Worker's waitUntil would hang.
      if (open) await client.end?.();
    },
  };
}
