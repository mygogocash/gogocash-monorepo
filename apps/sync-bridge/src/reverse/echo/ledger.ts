// The reverse mirror's write ledger (#3016 V4a; plan section 8.1 "Echoes",
// §8.2 and §11.2): sync.mirror_writes holds one row per (namespace,
// document, field group) a reverse write covers, with the keyed hash of
// what it writes (./paths-hash.ts), until the write's echo comes back
// through the forward stream.
//
//   recordIntent  the consumer, as bridge_reverse, before its Mongo write
//   matchEcho     the forward bridge, as bridge_rw, for a flipped group's event
//   findLost      rows still unechoed after 60 s, each reported at most once,
//                 its document named by a keyed reference (createDocRefHasher)
//   purge         echoed rows, and reported rows older than 1 h (§11.2)
//
// - Write-ahead. recordIntent is one INSERT statement on its own, committed
//   before the Mongo write is sent, so an echo that arrives at once always
//   finds its row. It never runs inside the consumer's batch transaction,
//   which commits only after every write is acknowledged.
// - Which row an echo matches (§8.1). Among the key's unechoed rows written
//   in the last 10 minutes, the oldest with an equal hash is the match; that
//   row and every older row for the key are marked echoed, and no newer row
//   is. Events for one document arrive in Mongo's order, so:
//     - V1, then V2 before V1's echo: V1's echo marks only V1, V2's marks V2;
//     - a whole-document replace records a row for every group, and with no
//       pre-image (fullDocumentBeforeChange is off) the forward side matches
//       every group of the event: a group two replaces write alike is
//       matched once by each event, so neither leaves a stray;
//     - A, B, A (a value flapping back within the echo delay), or A, a stray
//       B, A: each A echo marks its own write, and only the stray is
//       unmatched;
//     - A, A where the second write changes nothing in Mongo (a retry or a
//       replay of one image): the one event marks the first row, and the
//       second is left for the lost scan and the wiring slice's recheck
//       (below).
//   A match outside the 10-minute window fails; such a row is still marked
//   when a newer row of its key matches.
// - Reported at most once. The lost scan marks lost_at on each row it
//   returns, in the same statement, and holds those rows locked until its
//   transaction ends. On the pool, a crash or a failed page after the call
//   loses the report for good, and the purge deletes the row after 1 h. So
//   the caller runs findLost in a transaction and commits only after the
//   pager has accepted the page: a failed page rolls back, and the next scan
//   reports the rows again. Until that commit, a late matchEcho on a taken
//   row waits for the pager call to return or time out. A late echo, inside
//   10 minutes, still matches a row that was reported lost.
// - Never purged unreported. §11.2 deletes a row when it is echoed or after
//   1 h. An unechoed row older than 1 h goes only once the lost scan has
//   reported it, so a scan that did not run for an hour (a stopped process)
//   cannot let a purge remove a lost write before anyone hears of it. In
//   steady state the scan runs every few seconds and the two rules agree;
//   the cost is that retention now depends on the scan running (below).
// - Value-free by shape. Rows hold a namespace, a document key, a group
//   name, a 32-byte keyed hash and times. Each text column is under a CHECK
//   of its shape, so free text (a space, an @, non-ASCII, more than 128
//   characters) is refused even on a direct INSERT (23514). The doc_id CHECK
//   cannot tell a key from a value, though: a string _id that is itself a
//   plain ASCII username or phone number is stored as it is, as the outbox's
//   doc_id already stores it. So a report never carries the doc_id, nor the
//   hash: it names the document by docRef, an HMAC-SHA-256 of the namespace
//   and the doc_id under an injected key (plan §8.2 keeps HMAC(_id), not the
//   _id). Errors are an EchoError (a code and a namespace) or the adapter's
//   SqlError (a SQLSTATE).
//
// Grants (#3015 creates the roles; nothing here grants):
//   bridge_reverse  USAGE ON SCHEMA sync; INSERT (ns, doc_id, field_group,
//                   paths_hash): it cannot read, change or remove a row, or
//                   choose its written_at;
//   bridge_rw       USAGE ON SCHEMA sync; SELECT, UPDATE (echoed_at); EXECUTE
//                   on sync.mirror_writes_take_lost(integer) and
//                   sync.mirror_writes_purge().
// The lost scan and the purge are SECURITY DEFINER functions with fixed
// windows and a pinned search_path, so neither can be made to mark a row lost
// early or to purge a row the windows keep. That limits the functions, not
// the forward credential: bridge_rw's UPDATE (echoed_at) can still mark any
// row echoed, and so purgeable at once, so the lost-write evidence is only
// as trustworthy as bridge_rw. Moving the match into a third definer
// function and dropping that grant would close this; it changes the grant
// matrix, so it waits on #3015 or a founder decision.
//
// Not here, for the wiring slice, which should take these as acceptance:
// - calling recordIntent per write and matchEcho per event (inside the
//   forward applier's group transaction, so a replayed group re-matches
//   against the rows as they were);
// - the write that changes nothing in Mongo. A replay of an image Mongo
//   already holds, a retry after a crash, or a delete of an absent document
//   writes no oplog entry, so the stream never echoes it, and its row is
//   reported lost after 60 s unless a newer row of its key matches first.
//   Before paging, compare each lost row with Mongo's current hash of the
//   group (the same hash()) and page only when they differ; that also
//   settles the second row of a no-op retry, which the match rule leaves.
//   The recheck needs the row's doc_id, which no report carries: it reads it
//   by write_seq in the scan's transaction (bridge_rw holds SELECT) and keeps
//   it in memory;
// - findLost inside a transaction committed after the pager accepts the
//   page (above);
// - pages and logs carry the namespace, the group and counts only. A
//   report's docRef is for joining with the stray-write record (plan §8.2
//   stores HMAC(_id) in sync.stray_writes) and for on-call lookup, never
//   for a page or a log line;
// - the stray-write detector (V5) names its document by the same docRef,
//   so a lost write and a stray write of one document carry one reference.
//   Its doc_id is the text the capture trigger enqueues, the parent row's
//   key column (MirrorSpec.idColumn) as text: for a forward event, that
//   column's cell in toPg(model, documentKey).parent, never an HMAC of the
//   documentKey bytes;
// - a dead-man alert when sync.mirror_writes_take_lost has not run for N
//   minutes, since the purge keeps unreported rows until it does, or else
//   the retention exception recorded in ADR-0002.

import { createHmac, createSecretKey, type KeyObject } from "node:crypto";

import type { SqlClient, SqlQueryable } from "../../sql/client.ts";
import { checkKey, EchoError, MIN_KEY_BYTES, PATHS_HASH_BYTES, type EchoKey } from "./paths-hash.ts";

/** The DDL, one statement per entry, in order, every one idempotent. Nothing has been installed anywhere yet. */
const MIRROR_WRITES_STATEMENTS: readonly string[] = [
  "CREATE SCHEMA IF NOT EXISTS sync",

  // Plan §8.1: (ns, doc_id, field_group, write_seq, paths_hash, written_at),
  // plus when the row was echoed and when the lost scan reported it.
  // write_seq orders a key's rows; the windows read written_at.
  `CREATE TABLE IF NOT EXISTS sync.mirror_writes (
  write_seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ns text COLLATE "C" NOT NULL CHECK (ns ~ '^[A-Za-z0-9_-]{1,63}[.][A-Za-z0-9_.-]{1,200}$'),
  doc_id text COLLATE "C" NOT NULL CHECK (doc_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
  field_group text COLLATE "C" NOT NULL CHECK (field_group ~ '^[a-z][a-z0-9_]{0,62}$'),
  paths_hash bytea NOT NULL CHECK (octet_length(paths_hash) = 32),
  written_at timestamptz NOT NULL DEFAULT now(),
  echoed_at timestamptz,
  lost_at timestamptz
)`,

  "CREATE INDEX IF NOT EXISTS mirror_writes_key ON sync.mirror_writes (ns, doc_id, field_group, write_seq)",
  "CREATE INDEX IF NOT EXISTS mirror_writes_written_at ON sync.mirror_writes (written_at)",

  "REVOKE ALL ON sync.mirror_writes FROM PUBLIC",

  // Rows unechoed 60 s or more and not yet reported, oldest first, at most
  // p_limit (1 to 10_000): each is marked lost and returned, and returned
  // again only if the caller's transaction rolls back. A concurrent scan
  // skips the rows this one holds.
  `CREATE OR REPLACE FUNCTION sync.mirror_writes_take_lost(p_limit integer)
RETURNS TABLE (ns text, doc_id text, field_group text, write_seq bigint, written_ms bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  -- The pick is a materialized CTE, not an IN (SELECT ... LIMIT) in the
  -- UPDATE: Postgres may evaluate such a subquery more than once, and then
  -- marks more than p_limit rows (PGlite does not show it).
  WITH pick AS MATERIALIZED (
    SELECT l.write_seq FROM sync.mirror_writes AS l
    WHERE l.echoed_at IS NULL AND l.lost_at IS NULL AND l.written_at <= now() - interval '60 seconds'
    ORDER BY l.write_seq
    LIMIT greatest(1, least(p_limit, 10000))
    FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE sync.mirror_writes AS w SET lost_at = now()
    FROM pick
    WHERE w.write_seq = pick.write_seq
    AND w.echoed_at IS NULL AND w.lost_at IS NULL
    RETURNING w.ns, w.doc_id, w.field_group, w.write_seq, w.written_at
  )
  SELECT t.ns, t.doc_id, t.field_group, t.write_seq, floor(extract(epoch FROM t.written_at) * 1000)::int8
  FROM taken AS t ORDER BY t.write_seq
$fn$`,

  "REVOKE ALL ON FUNCTION sync.mirror_writes_take_lost(integer) FROM PUBLIC",

  // §11.2: deleted when echoed, or after 1 h once the lost scan has
  // reported it. An unechoed row younger than 1 h stays, reported or not,
  // and so does an older one no scan has reported yet.
  `CREATE OR REPLACE FUNCTION sync.mirror_writes_purge() RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  WITH gone AS (
    DELETE FROM sync.mirror_writes AS w
    WHERE w.echoed_at IS NOT NULL OR (w.lost_at IS NOT NULL AND w.written_at < now() - interval '1 hour')
    RETURNING 1
  )
  SELECT count(*)::int8 FROM gone
$fn$`,

  "REVOKE ALL ON FUNCTION sync.mirror_writes_purge() FROM PUBLIC",
];

/**
 * Creates what is missing; safe to run twice. CREATE INDEX IF NOT EXISTS
 * takes a SHARE lock on the table before it finds the index, so this waits
 * for in-flight ledger writes; every lock wait is bounded to 5 s (55P03).
 * Run it at install, not on a hot path.
 */
export async function applyMirrorWritesSchema(sql: SqlClient): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    for (const statement of MIRROR_WRITES_STATEMENTS) await tx.query(statement);
  });
}

/** One row of a reverse write: its key and the hash of what it writes to the group. */
export interface WriteIntent extends EchoKey {
  readonly hash: Uint8Array;
}

/** One forward event's view of a key: the hash of the group's paths in its post-image, or of its delete. */
export type EchoSeen = WriteIntent;

export interface EchoMatch {
  /** True when an unechoed row from the last 10 minutes had the hash. */
  readonly matched: boolean;
  /** The rows marked echoed: the match and every older unechoed row for the key. */
  readonly marked: number;
}

/**
 * A row still unechoed 60 s after it was written: no hash, no value, and no
 * doc_id. Its docRef may be stored (plan §8.2) but never paged or logged: a
 * page or a log line carries the namespace, the group and counts only.
 */
export interface LostWrite {
  readonly ns: string;
  readonly group: string;
  /** The document, as its keyed reference (DocRefHasher.ref): 64 hex digits. */
  readonly docRef: string;
  readonly writeSeq: bigint;
  readonly writtenAt: Date;
}

/** Names a document without its key: what a report or a stored stray-write row carries, never a page or a log line. */
export interface DocRefHasher {
  /** HMAC-SHA-256 of the namespace and the doc_id under the hasher's key, as 64 lower-case hex digits. */
  ref(ns: string, docId: string): string;
}

/** Bound into every reference, so it never equals a paths hash or another MAC made with the same key. */
const DOC_REF_DOMAIN = "gogocash/sync-bridge/mirror_writes/doc_ref/v1";
const UTF8 = new TextEncoder();

/**
 * A DocRefHasher holding `key`, at least 32 bytes, copied now. The key is
 * injected, as the paths hasher's is (its custody is founder item
 * 3016-FD-KEYS); nothing here generates, stores or logs one. Throws EchoError
 * key-invalid.
 */
export function createDocRefHasher(key: Uint8Array): DocRefHasher {
  if (!(key instanceof Uint8Array) || key.length < MIN_KEY_BYTES) throw new EchoError("key-invalid");
  // A KeyObject holds its own copy of the bytes.
  const secret: KeyObject = createSecretKey(key);
  return {
    ref(ns, docId) {
      const mac = createHmac("sha256", secret);
      // Length-prefixed, so no two (namespace, doc_id) pairs encode the same bytes.
      for (const part of [DOC_REF_DOMAIN, ns, docId]) {
        const bytes = UTF8.encode(part);
        const length = Buffer.alloc(4);
        length.writeUInt32BE(bytes.length);
        mac.update(length);
        mac.update(bytes);
      }
      return mac.digest("hex");
    },
  };
}

const DEFAULT_LOST_LIMIT = 1_000;
const MAX_LOST_LIMIT = 10_000;

function hexOf(key: EchoKey & { readonly hash: Uint8Array }): string {
  checkKey(key);
  const { hash } = key;
  if (!(hash instanceof Uint8Array) || hash.length !== PATHS_HASH_BYTES) throw new EchoError("target-invalid", key.ns);
  return Buffer.from(hash).toString("hex");
}

/**
 * Records the rows of one reverse write, in order, in one INSERT statement
 * of its own: run it on the pool, not inside a transaction that commits
 * after the write. Needs only INSERT on the four columns it names. Throws
 * EchoError target-invalid or intent-duplicate before any statement, or the
 * SqlError of the INSERT.
 */
export async function recordIntent(sql: SqlClient, intents: readonly WriteIntent[]): Promise<void> {
  if (intents.length === 0) return;
  const seen = new Set<string>();
  const columns: [string[], string[], string[], string[]] = [[], [], [], []];
  for (const intent of intents) {
    const hash = hexOf(intent);
    const key = `${intent.ns}\u0000${intent.docId}\u0000${intent.group}`;
    if (seen.has(key)) throw new EchoError("intent-duplicate", intent.ns);
    seen.add(key);
    columns[0].push(intent.ns);
    columns[1].push(intent.docId);
    columns[2].push(intent.group);
    columns[3].push(hash);
  }
  await sql.query(
    `INSERT INTO sync.mirror_writes (ns, doc_id, field_group, paths_hash)
     SELECT i.ns, i.doc_id, i.field_group, decode(i.hash, 'hex')
     FROM unnest($1::text[], $2::text[], $3::text[], $4::text[]) WITH ORDINALITY AS i(ns, doc_id, field_group, hash, ord)
     ORDER BY i.ord`,
    columns,
  );
}

/**
 * Marks the echo of `seen`, if any: see the header for which row matches.
 * One statement, so it can run in the caller's transaction (the forward
 * applier's group). Throws EchoError target-invalid before any statement, or
 * the SqlError of the UPDATE.
 */
export async function matchEcho(q: SqlQueryable, seen: EchoSeen): Promise<EchoMatch> {
  const hash = hexOf(seen);
  const { rows } = await q.query(
    `WITH matched AS (
       SELECT c.write_seq FROM sync.mirror_writes AS c
       WHERE c.ns = $1::text AND c.doc_id = $2::text AND c.field_group = $3::text
         AND c.echoed_at IS NULL AND c.paths_hash = decode($4::text, 'hex')
         AND c.written_at >= now() - interval '10 minutes'
       ORDER BY c.write_seq LIMIT 1
     )
     UPDATE sync.mirror_writes AS w SET echoed_at = now()
     FROM matched
     WHERE w.ns = $1::text AND w.doc_id = $2::text AND w.field_group = $3::text
       AND w.echoed_at IS NULL AND w.write_seq <= matched.write_seq
     RETURNING w.write_seq`,
    [seen.ns, seen.docId, seen.group, hash],
  );
  return { matched: rows.length > 0, marked: rows.length };
}

interface LostRow extends Record<string, unknown> {
  readonly ns: string;
  readonly doc_id: string;
  readonly field_group: string;
  readonly write_seq: bigint;
  readonly written_ms: bigint;
}

/**
 * The rows unechoed 60 s or more and not reported before, oldest first, at
 * most `limit` (default 1_000, at most 10_000); each is marked lost and
 * returned at most once, its document named by `refs`. Needs EXECUTE on
 * sync.mirror_writes_take_lost(integer). A bad limit (limit-invalid) or no
 * hasher (key-invalid) is refused before any statement runs.
 *
 * Run it inside a transaction and commit only after the pager has accepted
 * the page, so a failed page rolls back and the rows are reported again. On
 * the pool, a crash or a failed page after this resolves loses the report.
 * The rows stay locked until the transaction ends, so a late matchEcho on
 * one of them waits until then.
 */
export async function findLost(
  q: SqlQueryable,
  refs: DocRefHasher,
  options: { readonly limit?: number } = {},
): Promise<LostWrite[]> {
  const { limit = DEFAULT_LOST_LIMIT } = options;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LOST_LIMIT) throw new EchoError("limit-invalid");
  // Checked before the scan, which marks the rows it returns: a throw after it loses them on the pool.
  if (typeof (refs as Partial<DocRefHasher> | null | undefined)?.ref !== "function") throw new EchoError("key-invalid");
  const { rows } = await q.query<LostRow>(
    "SELECT ns, doc_id, field_group, write_seq, written_ms FROM sync.mirror_writes_take_lost($1::int4)",
    [limit],
  );
  return rows.map((row) => ({
    ns: row.ns,
    group: row.field_group,
    docRef: refs.ref(row.ns, row.doc_id),
    writeSeq: row.write_seq,
    writtenAt: new Date(Number(row.written_ms)),
  }));
}

/**
 * Deletes echoed rows, and rows older than 1 h that the lost scan has
 * reported; resolves with how many. Needs EXECUTE on
 * sync.mirror_writes_purge().
 */
export async function purge(q: SqlQueryable): Promise<number> {
  const { rows } = await q.query<{ purged: bigint }>("SELECT sync.mirror_writes_purge() AS purged");
  return Number(rows[0]!.purged);
}
