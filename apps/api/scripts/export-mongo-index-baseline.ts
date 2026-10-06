/**
 * READ-ONLY export of the MongoDB index baseline for the Neon Postgres migration.
 *
 * WHY THIS EXISTS: every Mongo index that survives into Postgres has to be
 * recreated deliberately, and several Mongo index semantics have no 1:1
 * Postgres form. The Mongoose schemas are not a reliable source for this:
 * hand-run index migrations, autoIndex drift and indexes dropped from a schema
 * but never from the database all make the live set differ from the declared
 * one. This script captures what the connected database ACTUALLY has, as a
 * stable JSON document that is the source for generating Postgres DDL and for
 * the CI parity diff.
 *
 * What it reads: one listCollections() for the database, then per collection
 * (system.* skipped, views and other non-plain types reported and skipped)
 * estimatedDocumentCount() — collection metadata, never a scan —,
 * listIndexes(), and the multikey probe below. Nothing else. The core takes a
 * `ReadOnlyBaselineDb` handle that exposes only those four reads, so a write
 * cannot even be expressed without changing the type, and the spec scans this
 * file for write, DDL, pipeline-output and broader document-read calls. A
 * user with the built-in `read` role is sufficient.
 *
 * Multikey probe: listIndexes() does not say whether an index is multikey,
 * and Postgres needs to know. Where Mongo indexes each element of an array,
 * Postgres needs a child table (one row per element) or a GIN index, and a
 * plain UNIQUE cannot express Mongo's per-element uniqueness. So, per
 * collection, every distinct path in any index key (except _id and the text,
 * 2dsphere, 2d, geoHaystack, hashed and wildcard keys) and each of its dotted
 * prefixes is probed once, one probe at a time, with
 *   findOne({ <path>: { $type: 'array' } }, { projection: { _id: 1 }, maxTimeMS })
 * Prefixes matter: for { items: [{ sku: 'a' }] } the query path items.sku
 * traverses into the elements and never sees an array, yet an index on
 * items.sku is multikey because items is. A path whose prefix already holds
 * an array is not probed again. Only whether a document came back is kept;
 * the returned document and its _id are discarded unread. Every probe is
 * counted in summary.multikeyProbe.
 *   COST: an index stores array elements, not arrays, so a probe is in effect
 *   a scan. When NO document holds an array at that path, the probe can read
 *   the whole collection, bounded server-side by maxTimeMS
 *   (MULTIKEY_PROBE_MAX_TIME_MS per probe) and served by a secondary when one
 *   exists (secondaryPreferred). A probe that runs out of time is recorded as
 *   unknown, never as "not multikey"; any other probe failure fails the run.
 *   --no-multikey-probe skips every probe and reports multikey as unknown.
 * The probe reflects the data at capture time: a path with no array today
 * may hold one tomorrow, and the index definition does not prevent it.
 *
 * Output shape (--json), deterministic for a given server state:
 *   - collections sorted by name, indexes sorted by name (code-unit order, not
 *     locale order, so the sort is identical on every machine);
 *   - each index in one fixed field order: name, key (ordered [field, value]
 *     pairs exactly as Mongo stores them), unique, sparse,
 *     partialFilterExpression, expireAfterSeconds, collation (locale, strength,
 *     then every other field the server reports except version, sorted; null
 *     for no collation and for the binary `simple` one, which is the same),
 *     hidden, otherOptions (every remaining option verbatim except v, keys
 *     sorted), uniqueNulls, multikey (true, false or 'unknown'),
 *     multikeyFields (key fields proven to traverse an array),
 *     multikeyUnknownFields (key fields whose probe was skipped or timed out),
 *     pgTraits, meta;
 *   - meta holds the volatile build details, kept out of the definition: v
 *     (the index format version) and collationVersion (the ICU version). Both
 *     follow the server version that built the index, not what the index
 *     means, so comparing them would make preview-vs-production diffs noisy;
 *   - BSON values (ObjectId, Date, Long, Decimal128, RegExp) as canonical
 *     relaxed EJSON, so nothing is lost to JSON.stringify;
 *   - `ns` is dropped: it repeats the collection and embeds the database name,
 *     so keeping it would make every preview-vs-production diff noisy;
 *   - `_id_` is reported as Mongo reports it (no `unique` field). Treat it as
 *     the primary key;
 *   - estimatedDocumentCount, every index's meta and summary.multikeyProbe
 *     vary between runs. The parity diff compares indexes without them:
 *       jq 'del(.collections[].estimatedDocumentCount, .collections[].indexes[]?.meta, .summary.multikeyProbe)'
 *
 * Postgres-relevant traits (pgTraits):
 *   unique-on-optional-field — every unique index whose key does not include
 *     _id. Optionality cannot be ruled out from the index alone, and the null
 *     semantics differ. uniqueNulls says which Mongo behavior applies:
 *       single-null  Mongo indexes a missing field as null and allows at most
 *                    ONE such document per key value; Postgres (NULLS
 *                    DISTINCT) allows many. Decide NOT NULL, NULLS NOT
 *                    DISTINCT, or a partial index.
 *       sparse       Mongo skips a document only when it is missing EVERY
 *                    field of the key. On a single-field key that means the
 *                    documents missing the field; on a compound key a
 *                    document with at least one of the fields is indexed
 *                    (its missing fields as null) and still collides.
 *                    Explicit nulls are always indexed and always collide.
 *       partial      Only documents matching the filter are constrained.
 *   multikey — an indexed path holds an array in at least one document: a
 *     child table or a GIN index, never a plain UNIQUE.
 *   partial — translate partialFilterExpression into the index WHERE clause.
 *   ttl — Postgres has no TTL; the expiry becomes a scheduled purge job.
 *   collation-accent-and-case-insensitive — strength 1 without caseLevel: an
 *     ICU nondeterministic collation (und-u-ks-level1) or unaccent().
 *   collation-case-insensitive — strength 2 without caseLevel: a lower()
 *     expression index or citext.
 *   collation — a non-simple, case-sensitive ICU collation (strength 3 or
 *     more, or caseLevel set): needs an explicit Postgres ICU collation.
 *   no-direct-equivalent — text, 2dsphere, 2d, geoHaystack, hashed and
 *     wildcard keys, and every unique multikey index: Mongo enforces
 *     uniqueness per array element across documents while letting one
 *     document repeat an element, which no plain UNIQUE constraint expresses.
 *
 * PDPA and secrets: prints collection names, field names, counts and index
 * definitions only. It reads documents only through the multikey probe, which
 * keeps one boolean per path and discards the returned _id unread, and it
 * never prints MONGO_URI. The target is shown as host + database name only,
 * with credentials and query options stripped, and only after the driver has
 * accepted the URI. Connection errors are printed with the URI, userinfo,
 * user and password redacted. The literal constants of a partial filter are
 * part of an index DEFINITION and are printed.
 *
 * Database: never hardcoded. It is read from the URI path. When the URI names
 * none, the driver default applies (`test` — which is also the real name of
 * the preview database), and the output says which one it resolved to.
 *
 * Usage (developer machine, target reachable):
 *   MONGO_URI='<read-only uri>' npm run export:mongo-index-baseline
 *   MONGO_URI='<read-only uri>' npm run -s export:mongo-index-baseline -- --json > mongo-index-baseline.json
 *   MONGO_URI='<read-only uri>' npm run export:mongo-index-baseline -- --no-multikey-probe
 * Use `-s` whenever stdout is redirected: npm prints its `> script` banner to
 * stdout, which would make the file invalid JSON. The dotenv banner goes to
 * stderr and does not affect stdout.
 *
 * Usage inside the API container (MONGO_URI is *.railway.internal and the
 * runtime image ships no npm; pass the whole command as ONE quoted argument,
 * WORKDIR is already /app/apps/api, flags need no `--` separator):
 *   railway ssh --environment production --service gogocash-api -- 'node -r ./scripts/register-swc-runtime.cjs scripts/export-mongo-index-baseline.ts --json'
 * When capturing that output to a local file, check it with `jq empty` before
 * treating it as a baseline.
 *
 * Exit codes: 0 success; 1 connection or read failure (nothing is written to
 * stdout, never a partial baseline); 2 usage error (MONGO_URI missing,
 * unknown argument).
 */

import 'dotenv/config';
import mongoose from 'mongoose';

const { EJSON } = mongoose.mongo.BSON;

/** Server-side time budget for each multikey array probe. */
export const MULTIKEY_PROBE_MAX_TIME_MS = 5_000;

/** Trait code -> human label. Key order is the canonical trait order. */
export const PG_TRAIT_LABELS = {
  'unique-on-optional-field': 'unique-on-optional-field (needs NULLS decision)',
  multikey: 'multikey (array) — needs child table / GIN, no plain UNIQUE',
  partial: 'partial (translate the filter to a partial-index WHERE clause)',
  ttl: 'ttl (Postgres has no TTL => scheduled purge job)',
  'collation-accent-and-case-insensitive':
    'collation-accent-and-case-insensitive (ICU nondeterministic und-u-ks-level1 or unaccent)',
  'collation-case-insensitive':
    'collation (case-insensitive => lower()/citext)',
  collation: 'collation (case-sensitive ICU => explicit Postgres collation)',
  'no-direct-equivalent':
    'text/2dsphere/2d/hashed/wildcard/unique multikey (no direct equivalent)',
} as const;

export type PgTrait = keyof typeof PG_TRAIT_LABELS;

const PG_TRAIT_ORDER = Object.keys(PG_TRAIT_LABELS) as PgTrait[];

export type UniqueNulls = 'single-null' | 'sparse' | 'partial';

export type IndexKeyPart = [field: string, value: number | string];

/** true: proven array; false: proven scalar-only; 'unknown': not proven. */
export type MultikeyStatus = boolean | 'unknown';

/**
 * Build details that follow the server version, not the index definition.
 * Excluded from the parity comparison.
 */
export interface IndexMeta {
  /** Index format version (`v`). */
  v: number | null;
  /** ICU version of the collation (`collation.version`). */
  collationVersion: string | null;
}

export interface NormalizedIndex {
  name: string;
  key: IndexKeyPart[];
  unique: boolean;
  sparse: boolean;
  partialFilterExpression: Record<string, unknown> | null;
  expireAfterSeconds: number | null;
  collation: Record<string, unknown> | null;
  hidden: boolean;
  otherOptions: Record<string, unknown>;
  uniqueNulls: UniqueNulls | null;
  multikey: MultikeyStatus;
  /** Key fields, in key order, proven to traverse an array. */
  multikeyFields: string[];
  /** Key fields, in key order, whose probe was skipped or timed out. */
  multikeyUnknownFields: string[];
  pgTraits: PgTrait[];
  meta: IndexMeta;
}

export interface MultikeyProbeSummary {
  mode: 'probed' | 'skipped';
  maxTimeMS: number | null;
  /** findOne probes issued. */
  probeCount: number;
  /** Probed paths that hold an array in at least one document. */
  arrayPathCount: number;
  /** Probes that hit maxTimeMS (their paths are unknown). */
  timedOutCount: number;
  /** Indexes whose multikey status is 'unknown'. */
  unknownIndexCount: number;
}

export interface BuildBaselineOptions {
  /** Run the read-only multikey array probes. Default true. */
  multikeyProbe?: boolean;
}

export interface BaselineCollection {
  name: string;
  type: string;
  estimatedDocumentCount: number | null;
  indexes: NormalizedIndex[] | null;
  skipped: string | null;
}

export interface MongoTargetDescription {
  host: string;
  /** Database named in the URI path, or null when the URI names none. */
  database: string | null;
}

export interface MongoIndexBaseline {
  baselineVersion: 2;
  target: {
    host: string;
    /** The database the driver actually resolved. */
    database: string;
    databaseSource: 'uri' | 'driver-default';
  };
  traitLegend: Record<PgTrait, string>;
  summary: {
    collectionCount: number;
    indexedCollectionCount: number;
    skippedCollectionCount: number;
    indexCount: number;
    traitCounts: Record<PgTrait, number>;
    multikeyProbe: MultikeyProbeSummary;
  };
  collections: BaselineCollection[];
}

/** The one document-read shape allowed: an array-type test on one path. */
export type ArrayProbeFilter = {
  readonly [path: string]: { readonly $type: 'array' };
};

export interface ArrayProbeOptions {
  readonly projection: { readonly _id: 1 };
  readonly maxTimeMS: number;
}

/**
 * The only surface the baseline may touch. A mongo `Db` satisfies it
 * structurally; anything not listed here (every write, every DDL call,
 * find cursors, aggregate, runCommand) is unreachable through this type.
 */
export interface ReadOnlyBaselineDb {
  readonly databaseName: string;
  listCollections(
    filter: Record<string, never>,
    options: { nameOnly: false },
  ): {
    toArray(): Promise<ReadonlyArray<{ name: string; type?: string }>>;
  };
  collection(name: string): {
    estimatedDocumentCount(): Promise<number>;
    listIndexes(): { toArray(): Promise<Record<string, unknown>[]> };
    /** The multikey probe; only whether it returns a document is used. */
    findOne(
      filter: ArrayProbeFilter,
      options: ArrayProbeOptions,
    ): Promise<unknown>;
  };
}

type BaselineCollectionHandle = ReturnType<ReadOnlyBaselineDb['collection']>;

const SPECIAL_KEY_TYPES = new Set([
  'text',
  '2dsphere',
  '2d',
  'geoHaystack',
  'hashed',
]);

/** Internal keys of a text index: term storage, not document paths. */
const TEXT_INDEX_KEYS = new Set(['_fts', '_ftsx']);

/** Mongo's MaxTimeMSExpired server error code. */
const MAX_TIME_MS_EXPIRED = 50;

/**
 * Index fields with a dedicated slot in NormalizedIndex. `v` is reported in
 * meta, not in otherOptions.
 */
const DEDICATED_INDEX_FIELDS = new Set([
  'name',
  'key',
  'unique',
  'sparse',
  'partialFilterExpression',
  'expireAfterSeconds',
  'collation',
  'hidden',
  'v',
]);

/** `ns` repeats the collection and embeds the database name. */
const OMITTED_INDEX_FIELDS = new Set(['ns']);

/** The ICU version: reported in meta, not in the collation definition. */
const VOLATILE_COLLATION_FIELDS = new Set(['version']);

const UNPARSEABLE_TARGET: MongoTargetDescription = {
  host: '<unparseable>',
  database: null,
};

/** One host[:port] or [ipv6][:port] entry of a connection-string authority. */
const HOST_ENTRY = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._%-]+)(?::\d{1,5})?$/;

const USAGE = [
  'Usage: export-mongo-index-baseline [--json] [--no-multikey-probe]',
  '',
  'Read-only. Lists every non-system collection in the MONGO_URI database with',
  'its estimated document count and normalized index definitions, flagged with',
  'Postgres-relevant traits.',
  '',
  '  --json               print the full machine-readable baseline (DDL source, parity diff)',
  '  --no-multikey-probe  skip the array probes; multikey is then reported as unknown',
  '  --help               print this message',
  '',
  "Multikey probe: one findOne({ <path>: { $type: 'array' } }) per indexed path,",
  `_id-only projection, maxTimeMS=${MULTIKEY_PROBE_MAX_TIME_MS} each. When no document holds an array at a path,`,
  'the probe can scan the whole collection (up to that limit) on a secondary when one',
  'exists. A probe that hits the limit reports multikey as unknown.',
].join('\n');

class BaselineUsageError extends Error {}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSetFlag(value: unknown): boolean {
  return value === true || value === 1;
}

/** Canonical relaxed EJSON: BSON types survive as {$oid}, {$date}, ... */
function toCanonical(value: unknown): unknown {
  return value === undefined ? null : EJSON.serialize(value, { relaxed: true });
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function groupThousands(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function parseBaselineArgs(argv: readonly string[]): {
  json: boolean;
  help: boolean;
  multikeyProbe: boolean;
} {
  const args = { json: false, help: false, multikeyProbe: true };
  for (const arg of argv) {
    if (arg === '--json') {
      args.json = true;
    } else if (arg === '--no-multikey-probe') {
      args.multikeyProbe = false;
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else {
      // Someone pasting the URI as an argument must not see it echoed back.
      const shown = /:\/\/|@/.test(arg)
        ? '<redacted: looks like a connection string>'
        : arg;
      throw new BaselineUsageError(
        `Unknown argument: ${shown}. Supported: --json, --no-multikey-probe, --help. This script is read-only and has no apply mode.`,
      );
    }
  }
  return args;
}

/**
 * Host(s) and database name from a MongoDB connection string, credentials
 * and query options stripped. Anything ambiguous comes back as
 * `<unparseable>` rather than a guess that could carry part of a password.
 */
export function describeMongoTarget(uri: string): MongoTargetDescription {
  const match = /^mongodb(?:\+srv)?:\/\/([^]*)$/.exec(uri.trim());
  if (!match) return { ...UNPARSEABLE_TARGET };
  const rest = match[1];
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
  const hostList = authority.slice(authority.lastIndexOf('@') + 1);
  const hosts = hostList.split(',');
  if (!hostList || !hosts.every((entry) => HOST_ENTRY.test(entry))) {
    return { ...UNPARSEABLE_TARGET };
  }
  let database: string | null = null;
  if (tail.startsWith('/')) {
    const pathEnd = tail.search(/[?#]/);
    const rawDatabase = (pathEnd === -1 ? tail : tail.slice(0, pathEnd)).slice(
      1,
    );
    // An @ in the path means a raw slash in the password shifted the
    // userinfo past the authority: the "host" above is not a host.
    if (rawDatabase.includes('@')) return { ...UNPARSEABLE_TARGET };
    database = rawDatabase ? safeDecode(rawDatabase) : null;
  }
  return { host: hosts.join(','), database };
}

function addWithDecoded(into: Set<string>, value: string): void {
  if (!value) return;
  into.add(value);
  into.add(safeDecode(value));
}

/** Strip the URI, its userinfo, user and password from arbitrary text. */
export function redactConnectionSecrets(
  text: string,
  uri: string | undefined,
): string {
  if (!uri) return text;
  const trimmed = uri.trim();
  const secrets = new Set<string>([uri, trimmed]);
  const match = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^]*)$/.exec(trimmed);
  if (match) {
    const rest = match[1];
    const authorityEnd = rest.search(/[/?#]/);
    const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
    // Both the strict authority and the greedy reading: over-redacting a
    // malformed URI is fine, under-redacting is not.
    for (const scope of [authority, rest]) {
      const at = scope.lastIndexOf('@');
      if (at <= 0) continue;
      const userinfo = scope.slice(0, at);
      const colon = userinfo.indexOf(':');
      const user = colon === -1 ? userinfo : userinfo.slice(0, colon);
      addWithDecoded(secrets, userinfo);
      addWithDecoded(secrets, colon === -1 ? '' : userinfo.slice(colon + 1));
      if (user.length >= 3) addWithDecoded(secrets, user);
    }
  }
  let redacted = text;
  const ordered = [...secrets]
    .filter((secret) => secret.length > 0)
    .sort((a, b) => b.length - a.length);
  for (const secret of ordered) {
    redacted = redacted.split(secret).join('<redacted>');
  }
  return redacted;
}

/**
 * The binary collation (`locale: 'simple'`) is Mongo's default, and the
 * server stores it as no collation at all, so it normalizes to null: a code
 * declaration that states it (the Solana rail's indexes, #2986) then compares
 * equal to the live index, which carries none.
 */
function normalizeCollation(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw) || raw.locale === 'simple') return null;
  const canonical = toCanonical(raw) as Record<string, unknown>;
  const normalized: Record<string, unknown> = {};
  for (const field of ['locale', 'strength']) {
    if (field in canonical) normalized[field] = canonical[field];
  }
  for (const field of Object.keys(canonical).sort(compareCodeUnits)) {
    if (!(field in normalized) && !VOLATILE_COLLATION_FIELDS.has(field)) {
      normalized[field] = canonical[field];
    }
  }
  return normalized;
}

function metaFor(raw: Readonly<Record<string, unknown>>): IndexMeta {
  const collationVersion = isRecord(raw.collation)
    ? raw.collation.version
    : undefined;
  return {
    v:
      raw.v === undefined || raw.v === null ? null : Number(toCanonical(raw.v)),
    collationVersion:
      collationVersion === undefined || collationVersion === null
        ? null
        : String(collationVersion),
  };
}

function keyPartsOf(raw: Readonly<Record<string, unknown>>): IndexKeyPart[] {
  return isRecord(raw.key)
    ? Object.entries(raw.key).map(([field, value]) => [
        field,
        toCanonical(value) as number | string,
      ])
    : [];
}

function isWildcardField(field: string): boolean {
  return field === '$**' || field.endsWith('.$**');
}

/**
 * Key fields that can be multikey: everything except _id (never an array),
 * the text/geo/hashed special keys, wildcard keys and a text index's
 * internal term keys.
 */
function multikeyCandidateFields(key: readonly IndexKeyPart[]): string[] {
  const isTextIndex = key.some(([, value]) => value === 'text');
  return key
    .filter(
      ([field, value]) =>
        field !== '_id' &&
        !(typeof value === 'string' && SPECIAL_KEY_TYPES.has(value)) &&
        !isWildcardField(field) &&
        !(isTextIndex && TEXT_INDEX_KEYS.has(field)),
    )
    .map(([field]) => field);
}

/** 'a.b.c' -> ['a', 'a.b', 'a.b.c']: an array at any level is multikey. */
function pathPrefixes(field: string): string[] {
  const segments = field.split('.');
  return segments.map((_, end) => segments.slice(0, end + 1).join('.'));
}

/** Every path to probe for these index keys, deduplicated, code-unit order. */
function multikeyProbePaths(
  keys: readonly (readonly IndexKeyPart[])[],
): string[] {
  const paths = new Set<string>();
  for (const key of keys) {
    for (const field of multikeyCandidateFields(key)) {
      for (const prefix of pathPrefixes(field)) paths.add(prefix);
    }
  }
  return [...paths].sort(compareCodeUnits);
}

/**
 * Multikey status of one index from the probe results. A path missing from
 * `arrayPaths` (probe skipped or timed out) is unknown, never "no array".
 */
function multikeyOf(
  key: readonly IndexKeyPart[],
  arrayPaths: ReadonlyMap<string, boolean> | null,
): Pick<
  NormalizedIndex,
  'multikey' | 'multikeyFields' | 'multikeyUnknownFields'
> {
  const multikeyFields: string[] = [];
  const multikeyUnknownFields: string[] = [];
  for (const field of multikeyCandidateFields(key)) {
    const prefixes = pathPrefixes(field);
    if (prefixes.some((prefix) => arrayPaths?.get(prefix) === true)) {
      multikeyFields.push(field);
    } else if (prefixes.some((prefix) => arrayPaths?.has(prefix) !== true)) {
      multikeyUnknownFields.push(field);
    }
  }
  let multikey: MultikeyStatus = false;
  if (multikeyFields.length > 0) {
    multikey = true;
  } else if (multikeyUnknownFields.length > 0) {
    multikey = 'unknown';
  }
  return { multikey, multikeyFields, multikeyUnknownFields };
}

interface ProbeTally {
  probeCount: number;
  arrayPathCount: number;
  timedOutCount: number;
}

function isMaxTimeExpired(error: unknown): boolean {
  return (
    isRecord(error) &&
    (error.code === MAX_TIME_MS_EXPIRED ||
      error.codeName === 'MaxTimeMSExpired')
  );
}

/**
 * The multikey probe: one findOne per path, one at a time. Returns only
 * path -> "some document holds an array here"; the returned document is
 * never read. A timed-out path is left out (unknown); any other failure
 * rejects, because a guessed "no array" would generate a wrong constraint.
 */
async function probeArrayPaths(
  handle: BaselineCollectionHandle,
  paths: readonly string[],
  tally: ProbeTally,
): Promise<Map<string, boolean>> {
  const arrayPaths = new Map<string, boolean>();
  for (const path of paths) {
    // Sorted order puts every prefix first. A proven-array prefix already
    // makes this longer path multikey, so it is not probed.
    const prefixes = pathPrefixes(path).slice(0, -1);
    if (prefixes.some((prefix) => arrayPaths.get(prefix) === true)) continue;
    tally.probeCount += 1;
    let hit: unknown;
    try {
      hit = await handle.findOne(
        { [path]: { $type: 'array' } },
        { projection: { _id: 1 }, maxTimeMS: MULTIKEY_PROBE_MAX_TIME_MS },
      );
    } catch (error) {
      if (!isMaxTimeExpired(error)) throw error;
      tally.timedOutCount += 1;
      continue;
    }
    const holdsArray = hit !== null && hit !== undefined;
    arrayPaths.set(path, holdsArray);
    if (holdsArray) tally.arrayPathCount += 1;
  }
  return arrayPaths;
}

function uniqueNullsFor(
  unique: boolean,
  sparse: boolean,
  partial: boolean,
  key: readonly IndexKeyPart[],
): UniqueNulls | null {
  if (!unique || key.some(([field]) => field === '_id')) return null;
  if (partial) return 'partial';
  if (sparse) return 'sparse';
  return 'single-null';
}

function collationTrait(
  collation: Record<string, unknown> | null,
): PgTrait | null {
  if (collation === null || collation.locale === 'simple') return null;
  const strength =
    typeof collation.strength === 'number' ? collation.strength : 3;
  // caseLevel adds case back at strength 1 or 2: case-sensitive ICU.
  if (collation.caseLevel === true) return 'collation';
  if (strength === 1) return 'collation-accent-and-case-insensitive';
  if (strength === 2) return 'collation-case-insensitive';
  return 'collation';
}

function hasSpecialKey(key: readonly IndexKeyPart[]): boolean {
  return key.some(
    ([field, value]) =>
      (typeof value === 'string' && SPECIAL_KEY_TYPES.has(value)) ||
      isWildcardField(field),
  );
}

/**
 * One raw listIndexes() entry -> the stable baseline shape. `arrayPaths` is
 * the multikey probe result for the collection (path -> holds an array);
 * without it, every multikey candidate field is reported as unknown.
 */
export function normalizeIndexSpec(
  raw: Readonly<Record<string, unknown>>,
  arrayPaths: ReadonlyMap<string, boolean> | null = null,
): NormalizedIndex {
  const key = keyPartsOf(raw);
  const unique = isSetFlag(raw.unique);
  const sparse = isSetFlag(raw.sparse);
  const partialFilterExpression = isRecord(raw.partialFilterExpression)
    ? (toCanonical(raw.partialFilterExpression) as Record<string, unknown>)
    : null;
  const expireAfterSeconds =
    raw.expireAfterSeconds === undefined || raw.expireAfterSeconds === null
      ? null
      : Number(toCanonical(raw.expireAfterSeconds));
  const collation = normalizeCollation(raw.collation);
  const otherOptions: Record<string, unknown> = {};
  for (const field of Object.keys(raw).sort(compareCodeUnits)) {
    if (
      DEDICATED_INDEX_FIELDS.has(field) ||
      OMITTED_INDEX_FIELDS.has(field) ||
      raw[field] === undefined
    ) {
      continue;
    }
    otherOptions[field] = toCanonical(raw[field]);
  }
  const uniqueNulls = uniqueNullsFor(
    unique,
    sparse,
    partialFilterExpression !== null,
    key,
  );
  const { multikey, multikeyFields, multikeyUnknownFields } = multikeyOf(
    key,
    arrayPaths,
  );

  const traits = new Set<PgTrait>();
  if (uniqueNulls !== null) traits.add('unique-on-optional-field');
  if (multikey === true) {
    traits.add('multikey');
    // Unique multikey is enforced per element across documents, while one
    // document may repeat an element: no plain UNIQUE expresses that.
    if (unique) traits.add('no-direct-equivalent');
  }
  if (partialFilterExpression !== null) traits.add('partial');
  if (expireAfterSeconds !== null) traits.add('ttl');
  const collationFlag = collationTrait(collation);
  if (collationFlag !== null) traits.add(collationFlag);
  if (hasSpecialKey(key)) traits.add('no-direct-equivalent');

  return {
    name: String(raw.name ?? ''),
    key,
    unique,
    sparse,
    partialFilterExpression,
    expireAfterSeconds,
    collation,
    hidden: isSetFlag(raw.hidden),
    otherOptions,
    uniqueNulls,
    multikey,
    multikeyFields,
    multikeyUnknownFields,
    pgTraits: PG_TRAIT_ORDER.filter((trait) => traits.has(trait)),
    meta: metaFor(raw),
  };
}

async function describeCollection(
  db: ReadOnlyBaselineDb,
  info: { name: string; type?: string },
  probe: ProbeTally | null,
): Promise<BaselineCollection> {
  const type = info.type ?? 'collection';
  if (type !== 'collection') {
    return {
      name: info.name,
      type,
      estimatedDocumentCount: null,
      indexes: null,
      skipped:
        type === 'view'
          ? 'views have no indexes of their own'
          : `type '${type}' is not baselined; export its indexes by hand`,
    };
  }
  const handle = db.collection(info.name);
  const estimatedDocumentCount = await handle.estimatedDocumentCount();
  const rawIndexes = await handle.listIndexes().toArray();
  const arrayPaths =
    probe === null
      ? null
      : await probeArrayPaths(
          handle,
          multikeyProbePaths(rawIndexes.map((raw) => keyPartsOf(raw))),
          probe,
        );
  const indexes = rawIndexes
    .map((raw) => normalizeIndexSpec(raw, arrayPaths))
    .sort((a, b) => compareCodeUnits(a.name, b.name));
  return {
    name: info.name,
    type,
    estimatedDocumentCount,
    indexes,
    skipped: null,
  };
}

function summarize(
  collections: readonly BaselineCollection[],
  probe: ProbeTally | null,
): MongoIndexBaseline['summary'] {
  const traitCounts = Object.fromEntries(
    PG_TRAIT_ORDER.map((trait) => [trait, 0]),
  ) as Record<PgTrait, number>;
  let indexedCollectionCount = 0;
  let indexCount = 0;
  let unknownIndexCount = 0;
  for (const collection of collections) {
    if (collection.indexes === null) continue;
    indexedCollectionCount += 1;
    for (const index of collection.indexes) {
      indexCount += 1;
      if (index.multikey === 'unknown') unknownIndexCount += 1;
      for (const trait of index.pgTraits) traitCounts[trait] += 1;
    }
  }
  return {
    collectionCount: collections.length,
    indexedCollectionCount,
    skippedCollectionCount: collections.length - indexedCollectionCount,
    indexCount,
    traitCounts,
    multikeyProbe: {
      mode: probe === null ? 'skipped' : 'probed',
      maxTimeMS: probe === null ? null : MULTIKEY_PROBE_MAX_TIME_MS,
      probeCount: probe?.probeCount ?? 0,
      arrayPathCount: probe?.arrayPathCount ?? 0,
      timedOutCount: probe?.timedOutCount ?? 0,
      unknownIndexCount,
    },
  };
}

/**
 * Build the full baseline. Collections, and the multikey probes within each,
 * are read one at a time to stay gentle on a live primary; any read failure
 * other than a probe timeout rejects the whole build, because a partial
 * baseline would silently drop indexes from the generated DDL.
 */
export async function buildMongoIndexBaseline(
  db: ReadOnlyBaselineDb,
  target: MongoTargetDescription,
  options: BuildBaselineOptions = {},
): Promise<MongoIndexBaseline> {
  const probe: ProbeTally | null =
    options.multikeyProbe === false
      ? null
      : { probeCount: 0, arrayPathCount: 0, timedOutCount: 0 };
  const listed = (await db.listCollections({}, { nameOnly: false }).toArray())
    .filter((info) => !info.name.startsWith('system.'))
    .sort((a, b) => compareCodeUnits(a.name, b.name));
  const collections: BaselineCollection[] = [];
  for (const info of listed) {
    collections.push(await describeCollection(db, info, probe));
  }
  return {
    baselineVersion: 2,
    target: {
      host: target.host,
      database: db.databaseName,
      databaseSource: target.database === null ? 'driver-default' : 'uri',
    },
    traitLegend: { ...PG_TRAIT_LABELS },
    summary: summarize(collections, probe),
    collections,
  };
}

function formatKey(key: readonly IndexKeyPart[]): string {
  if (key.length === 0) return '{}';
  const parts = key.map(
    ([field, value]) =>
      `${field}: ${typeof value === 'string' ? JSON.stringify(value) : String(value)}`,
  );
  return `{ ${parts.join(', ')} }`;
}

function indexFlags(index: NormalizedIndex): string[] {
  const flags: string[] = [];
  if (index.unique) flags.push('unique');
  if (index.sparse) flags.push('sparse');
  if (index.hidden) flags.push('hidden');
  if (index.expireAfterSeconds !== null) {
    flags.push(`ttl=${index.expireAfterSeconds}s`);
  }
  if (index.partialFilterExpression !== null) {
    flags.push(`partial=${JSON.stringify(index.partialFilterExpression)}`);
  }
  if (index.collation !== null) {
    const strength =
      index.collation.strength === undefined
        ? ''
        : `/${String(index.collation.strength)}`;
    flags.push(`collation=${String(index.collation.locale)}${strength}`);
  }
  if (index.multikey === true) {
    flags.push(`multikey=${index.multikeyFields.join(',')}`);
  } else if (index.multikey === 'unknown') {
    flags.push('multikey=unknown');
  }
  return flags;
}

function formatProbeLine(probe: MultikeyProbeSummary): string {
  if (probe.mode === 'skipped') {
    return `Multikey probe: skipped (--no-multikey-probe): multikey is unknown for ${probe.unknownIndexCount} index(es)`;
  }
  return `Multikey probe: ${probe.probeCount} read-only findOne probe(s), maxTimeMS=${probe.maxTimeMS} each: ${probe.arrayPathCount} array path(s), ${probe.timedOutCount} timed out, ${probe.unknownIndexCount} index(es) unknown`;
}

function traitHit(
  trait: PgTrait,
  collection: BaselineCollection,
  index: NormalizedIndex,
): string {
  const id = `${collection.name}.${index.name}`;
  if (trait === 'unique-on-optional-field')
    return `${id} (${index.uniqueNulls})`;
  if (trait === 'multikey') return `${id} (${index.multikeyFields.join(', ')})`;
  return id;
}

/** Human-readable report: definitions and counts only, never documents. */
export function formatBaselineSummary(baseline: MongoIndexBaseline): string {
  const { target, summary } = baseline;
  const source =
    target.databaseSource === 'uri'
      ? 'from URI'
      : 'driver default: the URI names no database';
  const lines = [
    '=== MongoDB index baseline (read-only) ===',
    `Target: host=${target.host} db=${target.database} (${source})`,
    `Collections: ${summary.collectionCount} (${summary.indexedCollectionCount} indexed, ${summary.skippedCollectionCount} skipped)  Indexes: ${summary.indexCount}`,
    formatProbeLine(summary.multikeyProbe),
    '',
  ];
  for (const collection of baseline.collections) {
    if (collection.indexes === null) {
      lines.push(
        `${collection.name}  [${collection.type}]  skipped: ${collection.skipped}`,
      );
      continue;
    }
    lines.push(
      `${collection.name}  ~${groupThousands(collection.estimatedDocumentCount ?? 0)} docs  ${collection.indexes.length} index(es)`,
    );
    const width = Math.max(0, ...collection.indexes.map((i) => i.name.length));
    for (const index of collection.indexes) {
      const traits =
        index.pgTraits.length > 0 ? `  [${index.pgTraits.join(', ')}]` : '';
      const detail = [formatKey(index.key), ...indexFlags(index)].join('  ');
      lines.push(`  ${index.name.padEnd(width)}  ${detail}${traits}`);
    }
  }
  lines.push('', '--- Postgres-relevant traits ---');
  for (const trait of PG_TRAIT_ORDER) {
    const hits: string[] = [];
    for (const collection of baseline.collections) {
      for (const index of collection.indexes ?? []) {
        if (!index.pgTraits.includes(trait)) continue;
        hits.push(traitHit(trait, collection, index));
      }
    }
    lines.push(`${PG_TRAIT_LABELS[trait]}: ${hits.length}`);
    for (const hit of hits) lines.push(`  ${hit}`);
  }
  lines.push(
    '',
    'Full machine-readable baseline (DDL source, CI parity diff): rerun with --json',
  );
  return lines.join('\n');
}

function describeError(error: unknown): string {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseBaselineArgs(argv);
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) {
    console.error(
      'MONGO_URI is required. Point it at the database to baseline; a user with the built-in read role is enough.',
    );
    return 2;
  }

  const conn = mongoose.createConnection(uri, {
    appName: 'export-mongo-index-baseline',
    readPreference: 'secondaryPreferred',
    autoIndex: false,
    autoCreate: false,
    bufferCommands: false,
  });
  try {
    await conn.asPromise();
    const baseline = await buildMongoIndexBaseline(
      conn.db,
      describeMongoTarget(uri),
      { multikeyProbe: args.multikeyProbe },
    );
    console.log(
      args.json
        ? JSON.stringify(baseline, null, 2)
        : formatBaselineSummary(baseline),
    );
    return 0;
  } finally {
    await conn.close();
  }
}

if (require.main === module) {
  main(process.argv.slice(2))
    .then(
      (code) => {
        process.exitCode = code;
      },
      (error: unknown) => {
        if (error instanceof BaselineUsageError) {
          console.error(error.message);
          process.exitCode = 2;
          return;
        }
        console.error(
          `export-mongo-index-baseline failed: ${redactConnectionSecrets(describeError(error), process.env.MONGO_URI)}`,
        );
        process.exitCode = 1;
      },
    )
    .finally(() => {
      // A failed server selection can leave driver monitors running. Never
      // leave an operator shell hanging; the timer is unref'd, so a clean
      // run exits immediately and never reaches it.
      setTimeout(() => process.exit(), 10_000).unref();
    });
}
