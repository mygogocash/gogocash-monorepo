// ddl/draft/admin-session.sql: the admin session snapshot (W1 S2; W1 Gate-1
// Q5 and Q8, recommended answers). One SECURITY DEFINER function returns, in
// one statement and so one MVCC snapshot, everything AuthAdminGuard,
// RolesGuard and AdminScopeService read for a request:
//
// - the identity.useradmins row by its lowercase ObjectId hex, projected as
//   the guard projects it (email, username, role, session_version, scope),
//   with the codec and fidelity cells a Worker needs to rebuild the values
//   the Node driver hands Nest. password and every other field never leave:
//   _extra_ejson is filtered by name, and the _extra_bson envelope is
//   reported only as a flag (extra_bytes) on which the Worker fails closed;
// - the forward bridge's freshness (snapshot v2, W1 S4a): sync.checkpoint's
//   state; the age of its caught-up heartbeat (caught_up_at, which the
//   running bridge stamps on this database's clock while it is caught up
//   with Mongo), aged on the same clock, so neither Mongo's clock nor the
//   bridge's enters it; the auth collections the mirror may not follow
//   (any sync.forward_pause or sync.ownership row for useradmins,
//   admin_roles or admin_regions, each table read only when it exists); and
//   the database clock itself, so the Worker can tell a cached or replayed
//   snapshot from one read now;
// - every app_config.admin_regions row (AdminScopeService.listRegions);
// - every identity.admin_roles row whose system is not true
//   (AdminRoleService.permissionsForRole filters system: false).
//
// admin_rw gets EXECUTE on the snapshot (and on the W1 read functions) and
// nothing else (roles/roles.sql, ADMIN DEFINER GRANTS), so it needs no grant
// on these tables, on the sync schema or on any codec or fidelity column;
// admin_fn_owner owns the functions (roles/admin-definer-owner.sql). The functions are PL/pgSQL so the draft
// applies before the bridge creates sync.checkpoint; a call before then fails
// (42P01, or 42703 before the bridge adds the heartbeat column), which the
// Worker answers with 503. Positional parameters keep
// pg_get_function_identity_arguments to the bare type, as the role diff
// spells it.

import type { DefinerFunction } from "../roles/definers.ts";

/**
 * The statement the admin-api Worker runs once per authenticated request. Its
 * text names now() because Hyperdrive decides whether a query may be cached
 * from the function names in its text (admin-api README, gap 6); the Worker
 * reads only `snapshot`, whose clock is the function's own.
 */
export const ADMIN_SESSION_SNAPSHOT_QUERY = 'SELECT "identity"."admin_session_snapshot"($1::text) AS snapshot, now() AS uncached';

/** The codec cells every projected row carries (codecCells below). */
const CODEC_COLUMNS = ["_null_present", "_extra_ejson", "_extra_bson"] as const;

/** The fields AuthAdminGuard projects (apps/api/src/admin/jwt-auth-admin.guard.ts:191-203). */
const ADMIN_SESSION_FIELDS = ["email", "username", "role", "session_version", "scope"] as const;
/** The fields AdminScopeService.listRegions maps (apps/api/src/admin/scope/admin-scope.service.ts:82-90). */
const ADMIN_REGION_FIELDS = ["slug", "label", "countryCodes"] as const;
/** The fields AdminRoleService.permissionsForRole filters and reads (apps/api/src/admin/roles/admin-role.service.ts:60-68). */
const ADMIN_ROLE_FIELDS = ["roleId", "system", "permissions"] as const;
/**
 * The collections the snapshot reads the mirror of. A forward pause or an
 * ownership row for any of them, in any database, means the mirror may not
 * follow Mongo, so the Worker refuses the read (admin-api README, gap 7).
 */
const AUTH_COLLECTIONS = ["useradmins", "admin_roles", "admin_regions"] as const;

/** A structured slot's presence cell (packages/data-model/src/transform/model.ts). */
export type StructuredState = "missing" | "null" | "empty" | "value";

/** The codec cells every snapshot row carries, filtered to the fields it projects. */
export interface SnapshotCodecCells {
  /** The projected fields stored as an explicit null (_null_present, filtered). */
  readonly null_present: readonly string[];
  /** The projected fields held in _extra_ejson, as canonical EJSON, in stored order; null when none. */
  readonly extra: Readonly<Record<string, unknown>> | null;
  /** The _extra_bson envelope carries extras (its x binary): the row must not be trusted field by field. */
  readonly extra_bytes: boolean;
}

export interface AdminSnapshotRow extends SnapshotCodecCells {
  readonly id: string;
  readonly email: string | null;
  readonly username: string | null;
  readonly role: string | null;
  /** numeric as text, so no value passes through a JS number in SQL. */
  readonly session_version: string | null;
  /** session_version__t: the BSON type number the bridge recorded. */
  readonly session_version_type: number | null;
  readonly session_version_neg_zero: boolean | null;
  readonly scope_state: StructuredState | null;
  /** scope_ejson, parsed by the driver: canonical EJSON, key order kept. */
  readonly scope_ejson: unknown;
}

export interface RegionSnapshotRow extends SnapshotCodecCells {
  readonly id: string;
  readonly slug: string | null;
  readonly label: string | null;
  readonly country_codes_state: StructuredState | null;
  readonly country_codes_ejson: unknown;
}

export interface CustomRoleSnapshotRow extends SnapshotCodecCells {
  readonly id: string;
  readonly role_id: string | null;
  readonly system: boolean | null;
  readonly permissions_state: StructuredState | null;
  readonly permissions_ejson: unknown;
}

/** What identity.admin_session_snapshot(text) returns (json), version 2 (W1 S4a). */
export interface AdminSessionSnapshotJson {
  readonly v: 2;
  readonly admin: AdminSnapshotRow | null;
  readonly bridge: {
    /** sync.checkpoint.state, or null when the bridge was never initialised. */
    readonly state: string | null;
    /**
     * The database clock less the bridge's caught-up heartbeat
     * (sync.checkpoint.caught_up_at), in ms; negative for a stamp ahead of
     * the clock; null before the first heartbeat and after any change of state.
     */
    readonly heartbeat_age_ms: number | null;
    /** The auth collections with a sync.forward_pause or sync.ownership row, in any database: distinct, in byte order. */
    readonly withheld: readonly string[];
  };
  /** The database clock (statement_timestamp()) the snapshot was read at, in ms since the epoch. */
  readonly db_now_ms: number;
  /** Ordered as Mongo's find().sort({ slug: 1 }): bytes, null first, then _id. */
  readonly regions: readonly RegionSnapshotRow[];
  /** system is not true, in _id order. */
  readonly custom_roles: readonly CustomRoleSnapshotRow[];
}

const sqlList = (names: readonly string[]) => `ARRAY[${names.map((name) => `'${name}'`).join(", ")}]`;

/** The codec cells of one row, filtered to `names`, as json_build_object arguments. */
function codecCells(alias: string, names: readonly string[]): string {
  return [
    `'null_present', ARRAY(`,
    `             SELECT n FROM unnest(${alias}._null_present) AS n`,
    `              WHERE n = ANY (${sqlList(names)})`,
    `              ORDER BY n),`,
    `           'extra', (`,
    `             SELECT json_object_agg(e.key, e.value ORDER BY e.ordinality)`,
    `               FROM json_each(${alias}._extra_ejson) WITH ORDINALITY AS e(key, value, ordinality)`,
    `              WHERE e.key = ANY (${sqlList(names)})),`,
    `           'extra_bytes', ${alias}._extra_bson IS NOT NULL`,
    `                          AND "identity"."admin_session__envelope_has_extras"(${alias}._extra_bson)`,
  ].join("\n");
}

/** The envelope helper's body: the text between its dollar quotes, as the draft creates it (PL/pgSQL). */
const ENVELOPE_HAS_EXTRAS_BODY = `
DECLARE
  doc ALIAS FOR $1;
  total integer := length(doc);
  pos integer := 4;
  len integer;
BEGIN
  IF total < 5 OR get_byte(doc, total - 1) <> 0 THEN
    RETURN true;
  END IF;
  IF (get_byte(doc, 0) | (get_byte(doc, 1) << 8) | (get_byte(doc, 2) << 16) | (get_byte(doc, 3) << 24)) <> total THEN
    RETURN true;
  END IF;
  WHILE pos < total - 1 LOOP
    IF pos + 8 > total - 1 THEN
      RETURN true;
    END IF;
    IF get_byte(doc, pos) <> 5 OR get_byte(doc, pos + 2) <> 0 THEN
      RETURN true;
    END IF;
    IF get_byte(doc, pos + 1) = 120 THEN
      RETURN true;
    END IF;
    len := get_byte(doc, pos + 3) | (get_byte(doc, pos + 4) << 8) | (get_byte(doc, pos + 5) << 16) | (get_byte(doc, pos + 6) << 24);
    IF len < 0 OR pos + 8 + len > total - 1 THEN
      RETURN true;
    END IF;
    pos := pos + 8 + len;
  END LOOP;
  RETURN false;
END;
`;

/** The snapshot's body: the text between its dollar quotes, as the draft creates it (PL/pgSQL). */
const ADMIN_SESSION_SNAPSHOT_BODY = `
DECLARE
  admin_id ALIAS FOR $1;
  admin_row json;
  bridge_state text;
  heartbeat_at timestamptz;
  withheld text[] := ARRAY[]::text[];
  region_rows json;
  role_rows json;
BEGIN
  IF admin_id IS NULL OR admin_id !~ '^[0-9a-f]{24}$' THEN
    RAISE EXCEPTION 'admin_session_snapshot: the admin id must be 24 lowercase hexadecimal digits'
      USING ERRCODE = '22023';
  END IF;

  SELECT json_build_object(
           'id', u.id,
           'email', u."email",
           'username', u."username",
           'role', u."role",
           'session_version', u."session_version"::text,
           'session_version_type', u."session_version__t",
           'session_version_neg_zero', u."session_version_neg_zero",
           'scope_state', u."scope_state",
           'scope_ejson', u."scope_ejson",
           ${codecCells("u", ADMIN_SESSION_FIELDS)})
    INTO admin_row
    FROM "identity"."useradmins" AS u
   WHERE u.id = admin_id;

  -- The bridge's caught-up heartbeat, stamped on this database's clock.
  SELECT c.state, c.caught_up_at INTO bridge_state, heartbeat_at
    FROM "sync"."checkpoint" AS c
   WHERE c.id = 1;

  -- The auth collections the mirror may not follow: a forward pause, a flip
  -- or a flip-back still catching up, matched on the collection part of
  -- <db>.<collection> in any database. The bridge creates each table apart
  -- from the checkpoint, and PL/pgSQL plans a statement only when it runs,
  -- so a table that does not exist is never read.
  IF to_regclass('sync.forward_pause') IS NOT NULL THEN
    withheld := withheld || ARRAY(
      SELECT substr(p.ns, strpos(p.ns, '.') + 1)
        FROM "sync"."forward_pause" AS p
       WHERE substr(p.ns, strpos(p.ns, '.') + 1) = ANY (${sqlList(AUTH_COLLECTIONS)}));
  END IF;
  IF to_regclass('sync.ownership') IS NOT NULL THEN
    withheld := withheld || ARRAY(
      SELECT substr(o.ns, strpos(o.ns, '.') + 1)
        FROM "sync"."ownership" AS o
       WHERE substr(o.ns, strpos(o.ns, '.') + 1) = ANY (${sqlList(AUTH_COLLECTIONS)}));
  END IF;

  SELECT coalesce(json_agg(json_build_object(
           'id', r.id,
           'slug', r."slug",
           'label', r."label",
           'country_codes_state', r."countryCodes_state",
           'country_codes_ejson', r."countryCodes_ejson",
           ${codecCells("r", ADMIN_REGION_FIELDS)})
         ORDER BY r."slug" COLLATE "C" NULLS FIRST, r.id COLLATE "C"), '[]'::json)
    INTO region_rows
    FROM "app_config"."admin_regions" AS r;

  SELECT coalesce(json_agg(json_build_object(
           'id', r.id,
           'role_id', r."roleId",
           'system', r."system",
           'permissions_state', r."permissions_state",
           'permissions_ejson', r."permissions_ejson",
           ${codecCells("r", ADMIN_ROLE_FIELDS)})
         ORDER BY r.id COLLATE "C"), '[]'::json)
    INTO role_rows
    FROM "identity"."admin_roles" AS r
   WHERE r."system" IS NOT TRUE;

  RETURN json_build_object(
    'v', 2,
    'admin', admin_row,
    'bridge', json_build_object(
      'state', bridge_state,
      'heartbeat_age_ms', CASE
                            WHEN heartbeat_at IS NULL THEN NULL
                            ELSE floor(extract(epoch FROM statement_timestamp() - heartbeat_at) * 1000)::bigint
                          END,
      'withheld', ARRAY(SELECT w FROM unnest(withheld) AS w GROUP BY w ORDER BY w COLLATE "C")),
    'db_now_ms', floor(extract(epoch FROM statement_timestamp()) * 1000)::bigint,
    'regions', region_rows,
    'custom_roles', role_rows);
END;
`;

/**
 * The snapshot and its envelope helper as the admin read model's owner role
 * owns them (src/roles/definers.ts): exactly the columns each reads. Keep it
 * in step with adminSessionSql(); test/definer-reads.pglite.spec.ts fails on
 * a column read but not listed, and on one listed but not read.
 */
export const ADMIN_SESSION_DEFINERS: readonly DefinerFunction[] = [
  {
    signature: "identity.admin_session_snapshot(text)",
    definer: true,
    callers: ["admin_rw"],
    language: "plpgsql",
    body: ADMIN_SESSION_SNAPSHOT_BODY,
    probe: ["64f0c0ffee0000000000a001"],
    reads: {
      "identity.useradmins": [
        "id",
        "email",
        "username",
        "role",
        "session_version",
        "session_version__t",
        "session_version_neg_zero",
        "scope_state",
        "scope_ejson",
        ...CODEC_COLUMNS,
      ],
      "sync.checkpoint": ["id", "state", "caught_up_at"],
      "sync.forward_pause": ["ns"],
      "sync.ownership": ["ns"],
      "app_config.admin_regions": ["id", "slug", "label", "countryCodes_state", "countryCodes_ejson", ...CODEC_COLUMNS],
      "identity.admin_roles": ["id", "roleId", "system", "permissions_state", "permissions_ejson", ...CODEC_COLUMNS],
    },
  },
  {
    signature: "identity.admin_session__envelope_has_extras(bytea)",
    definer: false,
    callers: [],
    language: "plpgsql",
    body: ENVELOPE_HAS_EXTRAS_BODY,
    reads: {},
  },
];

/** The body of ddl/draft/admin-session.sql (generate-ddl.ts adds the header). */
export function adminSessionSql(): string {
  return `CREATE SCHEMA IF NOT EXISTS "identity";

-- Whether a row's _extra_bson envelope (data-model codec.ts: one BSON document
-- of binaries named o, x, i or v) carries extras (x). An order-only envelope
-- (o) is the common case for Mongoose-written rows and carries no value.
-- Anything not shaped like the envelope counts as carrying extras, so the
-- caller fails closed.
CREATE FUNCTION "identity"."admin_session__envelope_has_extras"(bytea) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE STRICT
  SET search_path = pg_catalog, pg_temp
AS $fn$${ENVELOPE_HAS_EXTRAS_BODY}$fn$;
REVOKE ALL ON FUNCTION "identity"."admin_session__envelope_has_extras"(bytea) FROM PUBLIC;

CREATE FUNCTION "identity"."admin_session_snapshot"(text) RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $fn$${ADMIN_SESSION_SNAPSHOT_BODY}$fn$;
REVOKE ALL ON FUNCTION "identity"."admin_session_snapshot"(text) FROM PUBLIC;
`;
}
