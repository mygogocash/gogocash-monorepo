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
