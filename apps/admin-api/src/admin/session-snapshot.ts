// What AuthAdminGuard, RolesGuard and AdminScopeService read for a request,
// from one call of identity.admin_session_snapshot (packages/db
// ddl/draft/admin-session.sql), decoded as the Node driver hands it to Nest:
//
// - A field held in the row's extras wins over its typed cells: the bridge
//   puts there a value no typed column could hold (a number as a role, a
//   string as a session_version).
// - A typed cell: its value, an explicit null when _null_present lists it,
//   else missing (the driver's projection leaves the key out).
// - session_version is rebuilt from its BSON type tag: Int32 and Double as a
//   number (-0 kept), Int64 as a number within ±2^53 else an opaque Long,
//   Decimal128 as an opaque value, so the guard's strict equality decides as
//   it does in Nest.
// - Anything the bridge could not have written, and any row whose extras sit
//   in the BSON bytes envelope (which the function never returns), throws.
//   For the admin row that is the guard's 503; for a custom role or a region,
//   the read Nest makes later fails, a 500.
// - Only snapshot v2 is read (W1 S4a): it carries the bridge's heartbeat age,
//   the withheld auth collections and the database clock, which the
//   freshness gate needs (./freshness.ts). Any other version is the guard's
//   503, so a Worker and a draft that disagree fail closed.
import { ADMIN_SESSION_SNAPSHOT_QUERY, type AdminSessionSnapshotJson } from "../../../../packages/db/src/ddl/admin-session.ts";
import { fromCanonicalEjson } from "../../../../packages/workers-kernel/src/bson/decode.ts";
import { StoredValueError } from "../../../../packages/workers-kernel/src/bson/extras.ts";
import {
  SEA_ADMIN_REGION,
  type AdminRegionRecord,
  type AdminRow,
  type CustomAdminRole,
} from "../../../../packages/workers-kernel/src/index.ts";
import type { SqlClient } from "../../../../packages/workers-kernel/src/sql.ts";
import type { BridgeFreshness } from "./freshness.ts";

type AdminCells = NonNullable<AdminSessionSnapshotJson["admin"]>;
type RegionCells = AdminSessionSnapshotJson["regions"][number];
type CustomRoleCells = AdminSessionSnapshotJson["custom_roles"][number];
type CodecCells = Pick<AdminCells, "null_present" | "extra" | "extra_bytes">;

/** One request's session data, from a single read. */
export interface AdminSession {
  /** useradmins.findOne({ _id }) with AuthAdminGuard's projection, or null when there is no row. */
  readonly admin: AdminRow | null;
  /** The bridge's freshness; null for an authoritative source (a Nest callback), which no gate applies to. */
  readonly bridge: BridgeFreshness | null;
  /** admin_roles.findOne({ roleId, system: false }), over the same read. */
  customRole(roleId: string): CustomAdminRole | null;
  /** AdminScopeService.listRegions, over the same read. */
  regions(): AdminRegionRecord[];
}

/**
 * Where a request's session comes from (W1 Gate-1 Q5): the forward-mirrored
 * read model (recommended), or a Nest callback if the founder picks that.
 */
export interface AdminSessionSource {
  /** One read per request. Rejects when the read fails or its data cannot be trusted, which AuthAdminGuard answers with 503. */
  load(adminIdHex: string): Promise<AdminSession>;
}

/**
 * The Worker's own clock, in ms since the epoch (Date.now by default). The
 * session source reads it just before the snapshot query is sent and just
 * after its answer arrives; the freshness gate needs the snapshot's database
 * clock between the two. A spec injects a skewed one here.
 */
export type WallClock = () => number;

/** session_version__t (a BSON type number) to the canonical EJSON wrapper of that numeric type. */
const NUMERIC_WRAPPERS: Readonly<Record<number, string>> = {
  1: "$numberDouble",
  16: "$numberInt",
  18: "$numberLong",
  19: "$numberDecimal",
};

function projected(row: CodecCells, name: string, typed: () => unknown): unknown {
  if (row.extra !== null && Object.hasOwn(row.extra, name)) return fromCanonicalEjson(row.extra[name]);
  return typed();
}

function scalar(row: CodecCells, name: string, cell: unknown): unknown {
  return projected(row, name, () => (cell !== null ? cell : row.null_present.includes(name) ? null : undefined));
}

function structured(row: CodecCells, name: string, state: string | null, ejson: unknown, where: string): unknown {
  return projected(row, name, () => {
    if (state === "missing") return undefined;
    if (state === "null") return null;
    if ((state === "empty" || state === "value") && ejson !== null && ejson !== undefined) return fromCanonicalEjson(ejson);
    // 'empty' or 'value' without text means the value sits in the extras, read above; nothing else is written by the bridge.
    throw new StoredValueError(where);
  });
}

function sessionVersion(row: AdminCells): unknown {
  return projected(row, "session_version", () => {
    if (row.session_version === null) return row.null_present.includes("session_version") ? null : undefined;
    const wrapper = row.session_version_type === null ? undefined : NUMERIC_WRAPPERS[row.session_version_type];
    if (wrapper === undefined) throw new StoredValueError("useradmins.session_version");
    return fromCanonicalEjson({ [wrapper]: row.session_version_neg_zero === true ? "-0.0" : row.session_version });
  });
}

function adminRow(row: AdminCells): AdminRow {
  if (row.extra_bytes) throw new StoredValueError("useradmins._extra_bson");
  return {
    _id: row.id,
    email: scalar(row, "email", row.email),
    username: scalar(row, "username", row.username),
    role: scalar(row, "role", row.role),
    session_version: sessionVersion(row),
    scope: structured(row, "scope", row.scope_state, row.scope_ejson, "useradmins.scope"),
  };
}

/** Mongo's equality on one stored value: the same value, or an array holding it at its top level. */
function mongoEquals(stored: unknown, wanted: unknown): boolean {
  return stored === wanted || (Array.isArray(stored) && stored.some((item) => item === wanted));
}

function customRole(rows: readonly CustomRoleCells[], roleId: string): CustomAdminRole | null {
  for (const row of rows) {
    // Whether a row held as bytes matches cannot be known, so the read fails, as a failed Nest lookup does.
    if (row.extra_bytes) throw new StoredValueError("admin_roles._extra_bson");
    if (!mongoEquals(scalar(row, "roleId", row.role_id), roleId)) continue;
    if (!mongoEquals(scalar(row, "system", row.system), false)) continue;
    const permissions = structured(row, "permissions", row.permissions_state, row.permissions_ejson, "admin_roles.permissions");
    return { system: false, permissions: permissions as CustomAdminRole["permissions"] };
  }
  return null;
}

function regions(rows: readonly RegionCells[]): AdminRegionRecord[] {
  // listRegions answers the compiled region while admin_regions is empty.
  if (rows.length === 0) return [SEA_ADMIN_REGION];
  return rows.map((row) => {
    if (row.extra_bytes) throw new StoredValueError("admin_regions._extra_bson");
    const countryCodes = structured(row, "countryCodes", row.country_codes_state, row.country_codes_ejson, "admin_regions.countryCodes");
    return {
      slug: scalar(row, "slug", row.slug),
      label: scalar(row, "label", row.label),
      // [...row.countryCodes]: a value that is not iterable throws, as Nest's spread does.
      countryCodes: [...(countryCodes as Iterable<unknown>)],
    } as AdminRegionRecord;
  });
}

/**
 * Decodes the admin row at once (a failure is the guard's 503) and the custom
 * roles and regions when first asked. The bridge part goes to the gate as
 * read: the gate checks every value's type itself.
 */
function decodeSessionSnapshot(snapshot: AdminSessionSnapshotJson, sentAtMs: number, receivedAtMs: number): AdminSession {
  if (snapshot.v !== 2) throw new StoredValueError("admin session snapshot");
  const admin = snapshot.admin === null ? null : adminRow(snapshot.admin);
  const { state, heartbeat_age_ms: heartbeatAgeMs, withheld } = snapshot.bridge;
  return {
    admin,
    bridge: { state, heartbeatAgeMs, withheld, dbNowMs: snapshot.db_now_ms, sentAtMs, receivedAtMs },
    customRole: (roleId) => customRole(snapshot.custom_roles, roleId),
    regions: () => regions(snapshot.regions),
  };
}

/**
 * The read model: one call of identity.admin_session_snapshot under admin_rw,
 * through the request's SqlClient, between two reads of `clock`. In a Worker
 * Date.now() advances only at I/O, so the two reads bracket the query, and a
 * slow connect is not mistaken for a cached answer.
 */
export function readModelSessionSource(sql: SqlClient, clock: WallClock = Date.now): AdminSessionSource {
  return {
    async load(adminIdHex) {
      const sentAtMs = clock();
      const { rows } = await sql.query<{ snapshot: AdminSessionSnapshotJson }>(ADMIN_SESSION_SNAPSHOT_QUERY, [adminIdHex]);
      const receivedAtMs = clock();
      const snapshot = rows[0]?.snapshot;
      if (snapshot === undefined) throw new StoredValueError("admin session snapshot");
      return decodeSessionSnapshot(snapshot, sentAtMs, receivedAtMs);
    },
  };
}
