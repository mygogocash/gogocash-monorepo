// sync.stray_writes, the stray-write detector's table (#3016 V5a; plan
// sections 8.2 and 11.2): one row per stray write the detector found and per
// lost reverse write the ledger's lost scan reported (./detector.ts).
//
// - No field values, but not pseudonymous. A row holds the namespace, a
//   keyed HMAC of the document key, the forward group's resume token (a
//   stray's only), the top-level field names (declared names, or
//   `$undeclared` for every field the spec does not declare), its kind, the
//   detector's mode and two times. Plan §8.2 allows the stray's values too,
//   encrypted with a 30-day TTL "if kept"; none are kept, because their
//   encryption key is founder item 3016-FD-KEYS. The token is plan-listed
//   metadata, like sync.checkpoint's, and like it embeds the document key of
//   the group's last event in readable form (§11.2: "Tokens (embed document
//   ids)"; an ObjectId appears as plain hex, a string key hex-encoded); it
//   is what a replay of the stray starts from. So while the full token is
//   kept, anyone who can read the table can recover the key id_hmac stands
//   for, and id_hmac is a stable key for erasure and joins, not a shield.
//   Whether to keep the full token or only a part that cannot identify the
//   document is a founder question under 3016-FD-KEYS and §8.2.
// - Shape CHECKs. Every column but the token's content is under a CHECK of
//   its shape, so free text (a space, an @, a comma, non-ASCII) is refused
//   even on a direct INSERT (23514). The token is checked as one BSON frame
//   only (its length prefix and final NUL): a frame around chosen text
//   passes, so the token CHECK refuses bare free text, not every value.
// - Stamped. A BEFORE INSERT trigger sets detected_at to now() and paged_at
//   to NULL whatever the INSERT names, so the inserting role (bridge_rw,
//   whose grant from src/flip/grants.ts is table-wide) can neither backdate
//   a row out of the exit counter's window or into the purge's nor mark it
//   paged before the pager has seen it.
// - Paged once per committed take. sync.stray_writes_take_unpaged(limit)
//   marks paged_at on the unpaged rows it returns, oldest first, in one
//   statement, holding them locked until the caller's transaction ends; a
//   rollback returns them to the next call. A concurrent call skips the rows
//   another holds. Whoever may EXECUTE it can read (seq, ns, kind) of the
//   unpaged rows and mark every row paged without sending a page, which
//   suppresses those pages: the pager runs as bridge_rw, as the ledger's
//   take_lost does, so bridge_rw can. Grant it to a separate ops role if
//   the pager is split out of the forward process.
// - 30 days (§11.2). sync.stray_writes_purge() deletes paged rows found more
//   than 30 days ago. An unpaged row stays until it pages, so no stray is
//   purged before a page or a report line has gone out (as the ledger keeps
//   unreported lost writes); the cost is that retention then depends on the
//   pager scan running.
// - The exit counter. sync.stray_writes_count(ns, paths, since) counts the
//   strays (not the lost writes) of a namespace whose paths overlap `paths`
//   found since `since`: a field-group flip exits its soak only at 0. A
//   window that starts before the 30-day purge horizon could miss purged
//   rows, so it raises 22023 instead of counting. It filters on
//   detected_at, when the forward run handled the event, not when the event
//   happened, so it is read only after barrier lag zero (status
//   --wait-lag-zero); else a stray still in the forward backlog is not
//   counted yet.
// - The retention equals the production soak. §11.2 keeps a row 30 days
//   and §8 step 5 soaks a production flip 30 days, so one count cannot cover
//   a production soak: at the exit, since = T_switch is outside the
//   retention and raises 22023. Until a founder decision (Gate 1: keep kind
//   'stray' rows longer than the longest soak, which changes §11.2, or a
//   value-free per-(ns, path, day) count the purge keeps), the procedure is
//   two counts, each after lag zero: before day 30, since = T_switch; at the
//   exit, since = a time inside the first count's window. Both must be 0.
//   The 22023 guard stays until one of those lands.
//
// Grants (#3015 creates the roles; nothing here grants). bridge_rw holds
// USAGE ON SCHEMA sync and INSERT on the table (src/flip/grants.ts). It
// also needs EXECUTE on sync.stray_writes_take_unpaged(integer) and
// sync.stray_writes_purge(), which nothing grants yet: the install step
// must add them (next to swapping the flip grants suite's stand-in table
// for this DDL), or sendPages and purge fail with 42501. With them it can
// record, page (and so mark rows paged, above) and purge what the 30-day
// rule allows, but never SELECT, UPDATE or DELETE a row directly. The count
// is for the flip-exit check's reader (on-call, §11.2) and is granted with
// the install. The three functions are SECURITY DEFINER with fixed windows
// and a pinned search_path. Erasure by document (§11.2 "Delete by _id or
// user") is V7's, and must clear or delete the row's token as well as match
// id_hmac.

import type { SqlClient } from "../../sql/client.ts";

/** One stored field name: a declared path's shape, or the undeclared marker. */
const PATH = "([A-Za-z_][A-Za-z0-9_]{0,63}|[$]undeclared)";

/** The DDL, one statement per entry, in order, every one idempotent. Nothing has been installed anywhere yet. */
const STRAY_WRITES_STATEMENTS: readonly string[] = [
  "CREATE SCHEMA IF NOT EXISTS sync",

  // Plan §8.2: ns, HMAC(_id), token and paths; plus the kind, the mode, when
  // it was found and when it was paged.
  `CREATE TABLE IF NOT EXISTS sync.stray_writes (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ns text COLLATE "C" NOT NULL CHECK (ns ~ '^[A-Za-z0-9_-]{1,63}[.][A-Za-z0-9_.-]{1,200}$'),
  id_hmac bytea NOT NULL CHECK (octet_length(id_hmac) = 32),
  token bytea,
  paths text[] COLLATE "C" NOT NULL,
  kind text COLLATE "C" NOT NULL CHECK (kind IN ('stray', 'lost-reverse-write')),
  mode text COLLATE "C" NOT NULL CHECK (mode IN ('per-group', 'whole-store')),
  detected_at timestamptz NOT NULL DEFAULT now(),
  paged_at timestamptz,
  -- One BSON frame, as ./detector.ts checks it: a little-endian length
  -- prefix equal to the length (so bytes 2 and 3 are 0 at 16 KiB; checked
  -- first, so no prefix overflows) and a final NUL. A frame, not its content.
  CONSTRAINT stray_writes_token_shape CHECK (
    CASE
      WHEN token IS NULL THEN true
      WHEN octet_length(token) NOT BETWEEN 5 AND 16384 THEN false
      ELSE get_byte(token, 2) = 0 AND get_byte(token, 3) = 0
        AND get_byte(token, 0) + get_byte(token, 1) * 256 = octet_length(token)
        AND get_byte(token, octet_length(token) - 1) = 0
    END
  ),
  CONSTRAINT stray_writes_paths_shape CHECK (
    CASE
      WHEN cardinality(paths) = 0 THEN true
      WHEN array_ndims(paths) <> 1 OR cardinality(paths) > 512 THEN false
      ELSE array_position(paths, NULL) IS NULL
        AND array_to_string(paths, ',') ~ '^${PATH}(,${PATH})*$'
        AND length(array_to_string(paths, ',')) - length(replace(array_to_string(paths, ','), ',', '')) = cardinality(paths) - 1
    END
  ),
  CONSTRAINT stray_writes_kind_shape CHECK (
    CASE kind
      WHEN 'stray' THEN token IS NOT NULL AND cardinality(paths) >= 1
      ELSE token IS NULL
    END
  )
)`,

  "CREATE INDEX IF NOT EXISTS stray_writes_unpaged ON sync.stray_writes (seq) WHERE paged_at IS NULL",
  "CREATE INDEX IF NOT EXISTS stray_writes_ns_detected_at ON sync.stray_writes (ns, detected_at)",
  "CREATE INDEX IF NOT EXISTS stray_writes_detected_at ON sync.stray_writes (detected_at)",

  "REVOKE ALL ON sync.stray_writes FROM PUBLIC",

  `CREATE OR REPLACE FUNCTION sync.stray_writes_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  NEW.detected_at := now();
  NEW.paged_at := NULL;
  RETURN NEW;
END;
$fn$`,

  "REVOKE ALL ON FUNCTION sync.stray_writes_stamp() FROM PUBLIC",

  `CREATE OR REPLACE TRIGGER stray_writes_stamp BEFORE INSERT ON sync.stray_writes
FOR EACH ROW EXECUTE FUNCTION sync.stray_writes_stamp()`,

  // Unpaged rows, oldest first, at most p_limit (1 to 10_000): each is
  // marked paged and returned, and returned again only if the caller's
  // transaction rolls back. A materialized CTE, as in the ledger's lost
  // scan, so Postgres cannot mark more than p_limit rows.
  `CREATE OR REPLACE FUNCTION sync.stray_writes_take_unpaged(p_limit integer)
RETURNS TABLE (seq bigint, ns text, kind text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  WITH pick AS MATERIALIZED (
    SELECT s.seq FROM sync.stray_writes AS s
    WHERE s.paged_at IS NULL
    ORDER BY s.seq
    LIMIT greatest(1, least(p_limit, 10000))
    FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE sync.stray_writes AS w SET paged_at = now()
    FROM pick
    WHERE w.seq = pick.seq AND w.paged_at IS NULL
    RETURNING w.seq, w.ns, w.kind
  )
  SELECT t.seq, t.ns, t.kind FROM taken AS t ORDER BY t.seq
$fn$`,

  "REVOKE ALL ON FUNCTION sync.stray_writes_take_unpaged(integer) FROM PUBLIC",

  // §11.2: 30 days, once paged.
  `CREATE OR REPLACE FUNCTION sync.stray_writes_purge() RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  WITH gone AS (
    DELETE FROM sync.stray_writes AS w
    WHERE w.paged_at IS NOT NULL AND w.detected_at < now() - interval '30 days'
    RETURNING 1
  )
  SELECT count(*)::int8 FROM gone
$fn$`,

  "REVOKE ALL ON FUNCTION sync.stray_writes_purge() FROM PUBLIC",

  `CREATE OR REPLACE FUNCTION sync.stray_writes_count(p_ns text, p_paths text[], p_since timestamptz) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF p_ns IS NULL OR p_paths IS NULL OR p_since IS NULL OR p_since < now() - interval '30 days' THEN
    RAISE EXCEPTION 'the window must start inside the 30-day retention' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (
    SELECT count(*) FROM sync.stray_writes AS s
    WHERE s.kind = 'stray' AND s.ns = p_ns AND s.paths && p_paths AND s.detected_at >= p_since
  );
END;
$fn$`,

  "REVOKE ALL ON FUNCTION sync.stray_writes_count(text, text[], timestamptz) FROM PUBLIC",
];

/**
 * Creates what is missing; safe to run twice. CREATE INDEX IF NOT EXISTS and
 * CREATE OR REPLACE TRIGGER lock the table, so this waits for in-flight
 * inserts; every lock wait is bounded to 5 s (55P03). Run it at install, not
 * on a hot path.
 */
export async function applyStrayWritesSchema(sql: SqlClient): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    for (const statement of STRAY_WRITES_STATEMENTS) await tx.query(statement);
  });
}
