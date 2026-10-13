// The S1 golden authorization matrix (packages/workers-kernel/test/fixtures/
// admin-authz-matrix.json, recorded from Nest's real guards), replayed over
// HTTP through the admin-api pipeline: each case's rows written to PGlite the
// bridge's way, read back by identity.admin_session_snapshot, decoded, and
// judged by authorizeAdminRequest. The kernel replays the same cases without
// HTTP or SQL (packages/workers-kernel/test/admin-authz-matrix.spec.ts).
import { readFileSync } from "node:fs";

import { Double, Int32, ObjectId } from "mongodb";
import { expect } from "vitest";

import type { AdminSessionSnapshotJson } from "../../../../packages/db/src/ddl/admin-session.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import { adminRoute } from "../../src/admin/pipeline.ts";
import { createAdminApp } from "../../src/app.ts";
import type { AdminDatabase } from "./database.ts";

const MATRIX_SECRET = "test-admin-secret-do-not-use";
const MATRIX_NOW = new Date(1_790_000_000 * 1000);
const CLIENT_IP = "203.0.113.7";

type Row = Record<string, unknown> & { readonly _id: string };
type Answer =
  | { readonly outcome: "deny"; readonly status: number; readonly body: Record<string, unknown> & { path: string }; readonly headers: Record<string, string> }
  | { readonly outcome: "allow"; readonly user: Record<string, unknown> };

export interface MatrixCase {
  readonly id: string;
  readonly op: { readonly method: string; readonly path: string; readonly index: number };
  readonly request: { readonly method: string; readonly authorization: string | null };
  readonly env: Record<string, string>;
  readonly db: {
    readonly useradmin: "missing" | "read-error" | Row;
    readonly adminRoles: "read-error" | readonly { readonly roleId: string; readonly system: boolean; readonly permissions: readonly string[] }[];
  };
  readonly expect: Answer;
}

const matrix = JSON.parse(
  readFileSync(new URL("../../../../packages/workers-kernel/test/fixtures/admin-authz-matrix.json", import.meta.url), "utf8"),
) as { readonly schema: string; readonly cases: readonly MatrixCase[] };

/**
 * The cases an HTTP request can carry. A header value with leading or trailing
 * whitespace cannot: Node's parser (Nest) and fetch (the Worker) both strip
 * it before any guard runs, so those cases stay with the kernel's direct replay.
 */
export function httpCases(indexes: readonly number[]): MatrixCase[] {
  return matrix.cases.filter(
    (entry) => indexes.includes(entry.op.index) && (entry.request.authorization === null || entry.request.authorization === entry.request.authorization.trim()),
  );
}

export const allCasesFor = (indexes: readonly number[]) => matrix.cases.filter((entry) => indexes.includes(entry.op.index));

const PARAMS: Readonly<Record<string, string>> = { market: "TH", id: "64f0c0ffee0000000000b001", target: "home" };
const concrete = (template: string) => template.replace(/\{([A-Za-z0-9_]+)\}/g, (_, name: string) => PARAMS[name]!);

/** A matrix value as a Mongoose write stores it: an integer as Int32, any other number as Double. */
function bsonValue(value: unknown): unknown {
  if (typeof value === "number") return Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31 ? new Int32(value) : new Double(value);
  if (Array.isArray(value)) return value.map(bsonValue);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, bsonValue(item)]));
  return value;
}

const failingRead: SqlClient = {
  query: async () => {
    throw new Error("matrix: simulated useradmins read failure");
  },
};

/** The snapshot with one custom-role row the Worker cannot decode: the admin_roles lookup fails when RolesGuard makes it. */
function unreadableRoles(sql: SqlClient): SqlClient {
  return {
    async query<R extends Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const result = await sql.query<{ snapshot: AdminSessionSnapshotJson }>(text, params as never);
      const snapshot = result.rows[0]!.snapshot;
      const poisoned = {
        id: "64f0c0ffee0000000000d0ff",
        role_id: null,
        system: null,
        permissions_state: null,
        permissions_ejson: null,
        null_present: [],
        extra: null,
        extra_bytes: true,
      };
      return { rows: [{ snapshot: { ...snapshot, custom_roles: [poisoned] } }] as unknown as R[] };
    },
  };
}

export function matrixApp(ops: readonly string[]) {
  return createAdminApp({ now: () => MATRIX_NOW, routes: ops.map((op) => adminRoute(op, async ({ user }) => ({ user }))) });
}

/** Replays one case and checks Nest's recorded answer: status, the filter's body (timestamp aside, key order kept) and the guard's headers, or request.user. */
export async function replayCase(app: ReturnType<typeof matrixApp>, database: AdminDatabase, entry: MatrixCase): Promise<void> {
  await database.clear("identity.useradmins");
  await database.clear("identity.admin_roles");
  if (typeof entry.db.useradmin === "object") {
    const { _id, ...fields } = entry.db.useradmin;
    await database.load("useradmins", { _id: new ObjectId(_id), ...(bsonValue(fields) as object) });
  }
  if (Array.isArray(entry.db.adminRoles)) {
    await database.load(
      "admin_roles",
      ...entry.db.adminRoles.map((role, index) => ({ _id: new ObjectId((0xd000 + index).toString(16).padStart(24, "0")), ...(bsonValue(role) as object) })),
    );
  }
  await database.bridgeGroup(0);
  const sql = entry.db.useradmin === "read-error" ? failingRead : entry.db.adminRoles === "read-error" ? unreadableRoles(database.sql) : database.sql;
  const headers: Record<string, string> = entry.request.authorization === null ? {} : { authorization: entry.request.authorization };
  const response = await app.request(
    concrete(entry.op.path),
    { method: entry.request.method, headers },
    { ...entry.env, JWT_ADMIN_SECRET: MATRIX_SECRET, sql, clientIp: CLIENT_IP },
  );
  const text = await response.text();
  if (entry.expect.outcome === "deny") {
    expect(response.status, entry.id).toBe(entry.expect.status);
    for (const [name, value] of Object.entries(entry.expect.headers)) expect(response.headers.get(name), `${entry.id} ${name}`).toBe(value);
    if (entry.request.method === "HEAD") return expect(text).toBe("");
    const body = JSON.parse(text) as Record<string, unknown>;
    delete body.timestamp;
    expect(JSON.stringify(body), entry.id).toBe(JSON.stringify({ ...entry.expect.body, path: concrete(entry.expect.body.path) }));
  } else {
    expect(response.status, entry.id).toBe(200);
    expect(text, entry.id).toBe(entry.request.method === "HEAD" ? "" : JSON.stringify({ user: entry.expect.user }));
  }
}
