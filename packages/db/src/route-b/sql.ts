export type SqlParam = string | number | boolean | Date | null | string[];

export interface SqlResult<Row> {
  readonly rows: Row[];
}

export interface SqlClient {
  query<Row extends Record<string, unknown>>(
    text: string,
    params?: readonly SqlParam[],
  ): Promise<SqlResult<Row>>;
  transaction<T>(fn: (tx: SqlClient) => Promise<T>): Promise<T>;
}
