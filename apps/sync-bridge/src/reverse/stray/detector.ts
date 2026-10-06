// The stray-write detector (#3016 V5a; plan sections 8.1 "Echoes", 8.2 and
// 11.2) in report mode: it records each stray write and each lost reverse
// write in sync.stray_writes (./schema.ts) and pages them, and never halts
// or blocks a write because of one. Its fail-closed refusals (a
// contradiction in the ownership rows, the spec or the ledger; see
// ./classify.ts) do halt the forward group, as any throw from the sink
// does. Enforcing is the role fence's job: if the detector fires in report
// mode, the flipped fields move to their own collection (a Gate 2 step)
// before the fence is enforced (§8.2).
//
//   inspect     the forward bridge, as bridge_rw, for each event on a
//               namespace with a withheld group, inside the group's
//               transaction: reads the namespace's PG-owned groups, runs
//               ./classify.ts, and on a stray INSERTs its row in that
//               transaction, so a rolled-back group leaves no row and a
//               re-delivered one adds none (OwnedEventSink's contract)
//   recordLost  the ledger's lost scan (../echo/ledger.ts findLost) and one
//               INSERT of those rows as kind lost-reverse-write, in one
//               transaction: a failure rolls both back, and the next scan
//               reports the writes again
//   sendPages   takes the unpaged rows (marking them paged) and pages them,
//               in one transaction: kind stray as reverse.stray-write, kind
//               lost-reverse-write as reverse.lost-write
//   purge       paged rows older than 30 days (§11.2)
//   exitCount   the strays on a group's paths since the soak window began;
//               a field-group flip exits its soak only at 0, read after
//               barrier lag zero (below)
//
// - One page per (code, namespace) per committed sendPages call. A row pages
//   only after the transaction that wrote it commits, so a row is never
//   paged for a group that rolled back, and the scan marks the rows it pages
//   in the transaction it pages them in. That is at least once, not exactly
//   once: the pages go out before that transaction commits, so a crash or a
//   failed COMMIT after a send pages the rows again on the next call, as
//   does a sink that throws (the call rolls back as page-failed and the
//   next takes the rows again, re-sending any page that call had already
//   sent). One page covers all of a call's rows of its code and namespace:
//   a burst of strays in one collection is one page, and its report line
//   counts the rows. The AlertSink contract is never to reject (a delivery
//   failure is the sink's own report line), so a page that fails delivery
//   inside the sink is marked paged and not retried; the row and the
//   sink's report line keep the evidence. With no pager, the report line is
//   the only notice and counts as paged, as for the forward bridge's
//   alerts, so the 30-day purge then applies to the row.
// - The exit counter and the soak. The count filters on detected_at, when
//   the forward run handled the event, so run it only after barrier lag
//   zero (status --wait-lag-zero), or a stray still in the forward backlog
//   is not counted yet. The table keeps rows 30 days (§11.2) and a
//   production flip soaks 30 days (§8 step 5), so one call cannot cover a
//   production soak: at the exit, since = T_switch raises 22023. Until a
//   founder decision lands (./schema.ts), count twice, each after lag zero:
//   before day 30 with since = T_switch, and at the exit with since inside
//   the first count's window. Both must be 0.
// - The page's kind is the caller's. The forward run passes
//   reverse.stray-write and reverse.lost-write (src/ops/types.ts and the
//   copy in src/main.ts). The codes are fixed.
// - No field values; the token holds the key. Rows hold what ./schema.ts
//   allows. id_hmac is HMAC-SHA-256 over a fixed domain, the namespace and
//   the document key's text, with a key that is injected (custody: founder
//   item 3016-FD-KEYS), at least 32 bytes, copied into a KeyObject at
//   construction, never logged, and never generated here. But a stray row
//   also keeps the forward group's resume token, which contains the
//   document key of the group's last event in readable form (an ObjectId
//   as hex), as sync.checkpoint does. So while the full token is kept, a
//   stray row is not pseudonymous to anyone who can read the table, and
//   id_hmac only gives erasure and joins a stable key; the custody of the
//   HMAC key does not protect the document key. Pages carry the code and
//   the namespace; report lines carry codes, namespaces, group names and
//   counts. Errors are a StrayError (a code and a namespace) or the
//   adapter's SqlError (a SQLSTATE); a sink's error never travels on.
//
// Wired when ownership is configured (V5b, ./forward-sink.ts, src/connect.ts):
// the run's OwnedEventSink builds a StrayEvent and a MatchEcho (the document
// key's text as the outbox writes it, the post-image or delete hashed by
// ../echo/paths-hash.ts) and calls inspect inside the group's transaction.
// After that transaction commits, the run calls sendPages, so a stray pages
// once as reverse.stray-write. A sendPages failure does not drop the next
// forward group. The clear-halt probe uses the same sink and rolls its
// transaction back, so it leaves no row.
//
// Not wired: recordLost, purge, and a dead-man on them. The run's 5-minute
// tick is the source-check clock, not a stray scheduler. flipGrantStatements
// grants bridge_rw EXECUTE on sync.stray_writes_take_unpaged(integer) and
// sync.stray_writes_purge(); the forward run still only records and pages
// through OwnedEventSink. The lost-write recheck against Mongo's current
// hash (../echo/ledger.ts, "the write that changes nothing in Mongo") is
// not built here. The consumer start (W1) and the flip and rollback
// planners (V6) are not this slice. inspect reads owner 'pg' only, so once
// rollback step 5 writes owner 'mongo' with T_rb as since_token, an event
// at or before T_rb that the forward run handles after the flip (a stray
// from the last seconds of Postgres ownership) is not checked. The forward
// owner already knows which groups are withheld as before T_rb; checking
// those as PG-owned stays with the V6 planner.

import { createHmac, createSecretKey, type KeyObject } from "node:crypto";

import type { AlertKind, AlertSink, Report } from "../../ops/types.ts";
import type { SqlClient, SqlQueryable } from "../../sql/client.ts";
import { findLost, type DocRefHasher } from "../echo/ledger.ts";
import {
  checkEventShape,
  checkMode,
  classifyStray,
  compileStrayNamespaces,
  NAMESPACE,
  StrayError,
  UNDECLARED_PATH,
  type MatchEcho,
  type StrayEvent,
  type StrayMode,
  type StrayNamespace,
  type StraySpec,
  type StrayVerdict,
} from "./classify.ts";

/** The document key's text, as the outbox and the ledger store it (sync.mirror_writes's doc_id CHECK). */
const DOC_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MIN_KEY_BYTES = 32;
/** Bound into every MAC, so an id HMAC never equals a MAC made for another purpose with the same key. */
const DOMAIN = "gogocash/sync-bridge/stray_writes/id_hmac/v1";
/** sync.stray_writes's token bounds. */
const MIN_TOKEN_BYTES = 5;
const MAX_TOKEN_BYTES = 16_384;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 10_000;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;

/** The page code of each row kind. */
const PAGE_CODES: Readonly<Record<string, string>> = {
  stray: "reverse.stray-write",
  "lost-reverse-write": "reverse.lost-write",
};

export interface StrayIdHasher {
  /** The 32-byte keyed HMAC of a document key's text in `ns`. Throws ns-invalid or event-invalid for a shape it refuses. */
  hash(ns: string, docId: string): Uint8Array;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

/** A hasher holding `key`, at least 32 bytes, copied now; later changes to the caller's buffer do not reach it. */
export function createStrayIdHasher(key: Uint8Array): StrayIdHasher {
  if (!(key instanceof Uint8Array) || key.length < MIN_KEY_BYTES) throw new StrayError("key-invalid");
  // A KeyObject holds its own copy of the bytes.
  const secret: KeyObject = createSecretKey(key);
  const utf8 = new TextEncoder();
  return {
    hash(ns, docId) {
      if (typeof ns !== "string" || !NAMESPACE.test(ns)) throw new StrayError("ns-invalid");
      if (typeof docId !== "string" || !DOC_ID.test(docId)) throw new StrayError("event-invalid", ns);
      const mac = createHmac("sha256", secret);
      // Length-prefixed, so no two sequences of fields encode the same bytes.
      for (const part of [DOMAIN, ns, docId]) {
        const bytes = utf8.encode(part);
        mac.update(u32(bytes.length));
        mac.update(bytes);
      }
      return new Uint8Array(mac.digest());
    },
  };
}

export interface StrayDetectorOptions {
  /** Every mirrored namespace: its V1 spec and each group's top-level paths (the consumer's ReverseNamespace fits). */
  readonly namespaces: readonly StrayNamespace[];
  readonly mode: StrayMode;
  /** The id HMAC key: at least 32 bytes, injected (founder item 3016-FD-KEYS), copied at construction. */
  readonly idKey: Uint8Array;
  /** Where pages go and under which alert kind; absent, the report line is the only notice. */
  readonly pager?: { readonly sink: AlertSink; readonly kind: AlertKind };
  readonly report: Report;
}

export interface StrayPages {
  /** The rows marked paged. */
  readonly rows: number;
  /** The pages sent: one per (code, namespace) among those rows; 0 with no pager. */
  readonly pages: number;
}

export interface StrayDetector {
  /**
   * Classifies one forward event and, on a stray, records it through `tx`
   * (the forward group's transaction). Needs SELECT on sync.ownership,
   * INSERT on sync.stray_writes and what `matchEcho` needs. Throws a
   * StrayError before any statement for an unconfigured namespace or a
   * malformed event.
   */
  inspect(tx: SqlQueryable, event: StrayEvent, matchEcho: MatchEcho): Promise<StrayVerdict>;
  /**
   * Records the ledger's lost writes (each at most once), in one
   * transaction, and resolves with how many. `limit` (default 100, at most
   * 10_000) bounds one call. Needs EXECUTE on
   * sync.mirror_writes_take_lost(integer) and INSERT on sync.stray_writes.
   */
  recordLost(sql: SqlClient, options?: { readonly limit?: number }): Promise<number>;
  /**
   * Pages the unpaged rows, at most `limit` (default 100, at most 10_000),
   * in one transaction. A sink that throws rolls the call back as the
   * StrayError page-failed, so the rows stay unpaged for the next call.
   * Needs EXECUTE on sync.stray_writes_take_unpaged(integer).
   */
  sendPages(sql: SqlClient, options?: { readonly limit?: number }): Promise<StrayPages>;
  /** Deletes paged rows older than 30 days; resolves with how many. Needs EXECUTE on sync.stray_writes_purge(). */
  purge(q: SqlQueryable): Promise<number>;
  /**
   * The strays on `group`'s paths (and on undeclared fields, for the extras
   * group) found since `since`, which must lie inside the 30-day retention
   * (else the SqlError 22023, so a 30-day production soak takes two counts;
   * see the header). Run it after barrier lag zero. Needs EXECUTE on
   * sync.stray_writes_count(text, text[], timestamptz).
   */
  exitCount(q: SqlQueryable, target: { readonly ns: string; readonly group: string; readonly since: Date }): Promise<number>;
}

function checkLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new StrayError("limit-invalid");
}

/** Whether `token` could be one BSON document of sync.stray_writes's size: its length prefix and final NUL. */
function tokenShaped(token: unknown): token is Uint8Array {
  if (!(token instanceof Uint8Array) || token.length < MIN_TOKEN_BYTES || token.length > MAX_TOKEN_BYTES) return false;
  const declared = new DataView(token.buffer, token.byteOffset, 4).getInt32(0, true);
  return declared === token.length && token[token.length - 1] === 0;
}

function errorName(error: unknown): string {
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "unexpected-error";
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

export function createStrayDetector(options: StrayDetectorOptions): StrayDetector {
  const { mode, pager, report } = options;
  checkMode(mode);
  const ids = createStrayIdHasher(options.idKey);
  // The lost-write scan names documents only by a keyed reference (#3260).
  // The stray id hasher is that reference here, so a lost-reverse-write row
  // and a stray row for the same document carry the same id_hmac.
  const refs: DocRefHasher = { ref: (ns, docId) => hex(ids.hash(ns, docId)) };
  const specs = compileStrayNamespaces(options.namespaces);

  const say = (line: string): void => {
    try {
      report(line);
    } catch {
      // A broken reporter must not turn a detection into a crash.
    }
  };

  const specOf = (ns: string): StraySpec => {
    const spec = typeof ns === "string" ? specs.get(ns) : undefined;
    if (spec === undefined) throw new StrayError("ns-unconfigured", ns);
    return spec;
  };

  return {
    async inspect(tx, event, matchEcho) {
      const spec = specOf(event?.ns);
      if (typeof event.docId !== "string" || !DOC_ID.test(event.docId) || !tokenShaped(event.token)) {
        throw new StrayError("event-invalid", spec.ns);
      }
      checkEventShape(event, spec.ns);
      const { rows } = await tx.query<{ field_group: string }>(
        "SELECT o.field_group FROM sync.ownership o WHERE o.ns = $1::text AND o.owner = 'pg'",
        [spec.ns],
      );
      const verdict = await classifyStray({
        mode,
        spec,
        pgOwned: new Set(rows.map((row) => row.field_group)),
        event,
        matchEcho,
      });
      if (verdict.kind !== "stray") return verdict;
      await tx.query(
        `INSERT INTO sync.stray_writes (ns, id_hmac, token, paths, kind, mode)
         VALUES ($1::text, decode($2::text, 'hex'), decode($3::text, 'hex'), $4::text[], 'stray', $5::text)`,
        [spec.ns, hex(ids.hash(spec.ns, event.docId)), hex(event.token), verdict.paths, mode],
      );
      say(`reverse stray write in ${spec.ns}: ${verdict.groups.join(",")} (${verdict.paths.length} paths), ${mode} mode`);
      return verdict;
    },

    async recordLost(sql, opts = {}) {
      const { limit = DEFAULT_LIMIT } = opts;
      checkLimit(limit);
      return sql.transaction(async (tx) => {
        const lost = await findLost(tx, refs, { limit });
        if (lost.length === 0) return 0;
        const columns: [string[], string[], string[]] = [[], [], []];
        const perNs = new Map<string, number>();
        for (const row of lost) {
          // A namespace or group the detector has no spec for still records
          // and pages, with no paths; the row keeps the evidence.
          const paths = specs.get(row.ns)?.paths.get(row.group) ?? [];
          columns[0].push(row.ns);
          columns[1].push(row.docRef);
          columns[2].push(paths.join(","));
          perNs.set(row.ns, (perNs.get(row.ns) ?? 0) + 1);
        }
        // Names never hold a comma (the specs and the table refuse one), so
        // each row's paths travel as one comma-joined text.
        await tx.query(
          `INSERT INTO sync.stray_writes (ns, id_hmac, paths, kind, mode)
           SELECT i.ns, decode(i.id, 'hex'), string_to_array(i.paths, ','), 'lost-reverse-write', $4::text
           FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS i(ns, id, paths, ord)
           ORDER BY i.ord`,
          [...columns, mode],
        );
        for (const [ns, count] of perNs) say(`reverse lost write in ${ns}: ${count} recorded`);
        return lost.length;
      });
    },

    async sendPages(sql, opts = {}) {
      const { limit = DEFAULT_LIMIT } = opts;
      checkLimit(limit);
      return sql.transaction(async (tx) => {
        const { rows } = await tx.query<{ seq: bigint; ns: string; kind: string }>(
          "SELECT t.seq, t.ns, t.kind FROM sync.stray_writes_take_unpaged($1::int4) AS t",
          [limit],
        );
        const groups = new Map<string, { code: string; ns: string; count: number }>();
        for (const row of rows) {
          const code = PAGE_CODES[row.kind] ?? "reverse.stray-write";
          const key = `${code}\u0000${row.ns}`;
          const entry = groups.get(key);
          if (entry === undefined) groups.set(key, { code, ns: row.ns, count: 1 });
          else entry.count += 1;
        }
        let pages = 0;
        for (const { code, ns, count } of groups.values()) {
          say(`reverse page ${code} in ${ns}: ${count} rows${pager === undefined ? "; no pager configured" : ""}`);
          if (pager === undefined) continue;
          pages += 1;
          try {
            await pager.sink.send({ kind: pager.kind, code, ns });
          } catch (error) {
            // Roll back, so the rows stay unpaged and the next call pages
            // them; only the error's name is said, never its message.
            say(`reverse page not delivered (${code}): ${errorName(error)}`);
            throw new StrayError("page-failed", ns);
          }
        }
        return { rows: rows.length, pages };
      });
    },

    async purge(q) {
      const { rows } = await q.query<{ purged: bigint }>("SELECT sync.stray_writes_purge() AS purged");
      return Number(rows[0]!.purged);
    },

    async exitCount(q, target) {
      const spec = specOf(target?.ns);
      const paths = spec.paths.get(target.group);
      if (paths === undefined) throw new StrayError("group-unknown", spec.ns);
      const { since } = target;
      if (!(since instanceof Date) || Number.isNaN(since.getTime())) throw new StrayError("since-invalid", spec.ns);
      const counted = target.group === spec.extrasGroup ? [...paths, UNDECLARED_PATH] : [...paths];
      const { rows } = await q.query<{ strays: bigint }>(
        "SELECT sync.stray_writes_count($1::text, $2::text[], $3::timestamptz) AS strays",
        [spec.ns, counted, since.toISOString()],
      );
      return Number(rows[0]!.strays);
    },
  };
}
