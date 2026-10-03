/**
 * The bridge configuration: the command from argv, the two targets from the
 * environment, and nothing else.
 *
 * Connection strings come only from SYNC_BRIDGE_MONGO_URI and
 * SYNC_BRIDGE_PG_URL, never from argv, so they stay out of shell history and
 * the process list. This mirrors apps/ops-run/src/target.ts (parseTarget)
 * without importing it: the Mongo URI must name an application database (the
 * driver's silent default, `test`, is a real database name on preview), and
 * `admin`, `local` and `config` are refused.
 *
 * Value safety. No error message echoes a URI, host, user or password, and the
 * parsed `uri` and `url` are non-enumerable, so JSON.stringify and
 * util.inspect of a config never show them. A target is identified by its
 * `fingerprint`, a 16-hex sha256 prefix over the scheme, the sorted
 * lower-cased hosts and the database: equal for the same target whatever the
 * credentials, options or host order, and it never contains a host name.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import { compareTs, type OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";

export type ConfigErrorCode =
  | "MONGO_URI_MISSING"
  | "MONGO_URI_INVALID"
  | "MONGO_URI_NO_DATABASE"
  | "MONGO_URI_SERVER_DATABASE"
  | "PG_URL_MISSING"
  | "PG_URL_INVALID"
  | "PG_URL_SSLMODE"
  | "PG_TLS_VERIFY_DISABLED"
  | "START_NOW_REFUSED"
  | "ARCHIVE_META_INVALID"
  | "ARCHIVE_OPLOG_EMPTY"
  | "USAGE";

export class ConfigError extends Error {
  readonly code: ConfigErrorCode;

  constructor(code: ConfigErrorCode, message: string) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
  }
}

export interface MongoTarget {
  readonly database: string;
  readonly fingerprint: string;
  /** Non-enumerable. */
  readonly uri: string;
}

export interface PgTarget {
  readonly fingerprint: string;
  /** Non-enumerable. */
  readonly url: string;
}

export interface BridgeConfig {
  readonly command: "init" | "run";
  /** The archive-meta/v1 file for `init`; null for `run`. */
  readonly archiveMetaPath: string | null;
  readonly mongo: MongoTarget;
  readonly pg: PgTarget;
}

export interface ArchiveBounds {
  /** archive-meta oplog.first_ts: the inclusive stream start (plan §6.1). */
  readonly startAt: OplogTs;
  /** archive-meta oplog.last_ts: T0, the snapshot point. */
  readonly t0: OplogTs;
}

const MONGO_ENV = "SYNC_BRIDGE_MONGO_URI";
const PG_ENV = "SYNC_BRIDGE_PG_URL";

const USAGE_TEXT =
  "usage: sync-bridge init --archive-meta <path> | sync-bridge run " +
  `(connection strings come from ${MONGO_ENV} and ${PG_ENV} only)`;

const CONNECTION_STRING = /[a-z][a-z0-9+.-]*:\/\//i;
const MONGO_SHAPE = /^(mongodb(?:\+srv)?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i;
const PG_SHAPE = /^(postgres(?:ql)?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i;
const HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::(\d{1,5}))?$/;
/** Stricter than either server, so a name is always safe to print. */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const SERVER_DATABASES = new Set(["admin", "local", "config"]);
/**
 * Query parameters the bridge accepts on the Postgres URL, compared exactly as
 * written: a percent- or plus-encoded name is not one of them. node-postgres
 * also reads host, port, user, password, database, options and ssl from the
 * query string, where they would silently override the URL the fingerprint
 * describes or its TLS settings.
 */
const PG_PARAMETERS = new Set(["sslmode", "sslrootcert", "sslcert", "sslkey", "sslnegotiation"]);
/** The parameters node-postgres reads as file paths. */
const PG_FILE_PARAMETERS = new Set(["sslrootcert", "sslcert", "sslkey"]);
/** A space or an ASCII control character anywhere in the URL. */
const SPACE_OR_CONTROL = /[\u0000-\u0020\u007f]/;
/**
 * pg-connection-string 2.14.0 re-encodes a string that matches
 * / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i. This is that pattern without the space
 * (refused by SPACE_OR_CONTROL), plus a percent sign one or two characters
 * from the end.
 */
const MALFORMED_ESCAPE = /%[^a-f0-9]|%[a-f0-9][^a-f0-9]|%[a-f0-9]?$/i;
/** The TLS-wide switch Node reads in tls.connect when no option overrides it. */
const NODE_TLS_SWITCH = "NODE_TLS_REJECT_UNAUTHORIZED";
const UINT32_MAX = 0xffff_ffff;

function fingerprint(scheme: string, hosts: readonly string[], database: string): string {
  return createHash("sha256").update(`${scheme}\n${hosts.join(",")}\n${database}`).digest("hex").slice(0, 16);
}

/** Lower-cased hosts with the default port made explicit, de-duplicated and sorted, or null if any is unreadable. */
function normalizeHosts(authority: string, defaultPort: number | null): string[] | null {
  // Everything before the last `@` is credentials and is never kept.
  const hosts = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase().split(",");
  const normalized: string[] = [];
  for (const host of hosts) {
    const match = HOST.exec(host);
    if (match === null) return null;
    normalized.push(match[1] === undefined && defaultPort !== null ? `${host}:${defaultPort}` : host);
  }
  return [...new Set(normalized)].sort();
}

function decodeDatabase(path: string | undefined): string | null {
  try {
    return decodeURIComponent((path ?? "").slice(1));
  } catch {
    return null;
  }
}

function withSecret<T extends object, K extends string>(target: T, key: K, value: string): T & Record<K, string> {
  return Object.freeze(Object.defineProperty(target, key, { value, enumerable: false })) as T & Record<K, string>;
}

function parseMongoUri(raw: string | undefined): MongoTarget {
  const uri = raw?.trim() ?? "";
  if (uri === "") throw new ConfigError("MONGO_URI_MISSING", `${MONGO_ENV} is not set`);
  const match = MONGO_SHAPE.exec(uri);
  if (match === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} is not a mongodb:// or mongodb+srv:// connection string (value not echoed)`);
  }
  const scheme = match[1]!.toLowerCase();
  const hosts = normalizeHosts(match[2]!, scheme === "mongodb" ? 27017 : null);
  if (hosts === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} has a host list the bridge cannot read (value not echoed)`);
  }
  const database = decodeDatabase(match[3]);
  if (database === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} has a database name that is not valid percent-encoding (value not echoed)`);
  }
  if (database === "") {
    throw new ConfigError("MONGO_URI_NO_DATABASE", `${MONGO_ENV} names no database; the bridge needs an explicit /<database> in the path`);
  }
  if (!DATABASE_NAME.test(database)) {
    throw new ConfigError("MONGO_URI_INVALID", `${MONGO_ENV} names a database the bridge does not accept (letters, digits, '_' and '-' only; value not echoed)`);
  }
  if (SERVER_DATABASES.has(database)) {
    throw new ConfigError("MONGO_URI_SERVER_DATABASE", `${MONGO_ENV} names the server database ${database}; name the application database instead`);
  }
  return withSecret({ database, fingerprint: fingerprint(scheme, hosts, database) }, "uri", uri);
}

/**
 * The Postgres target from SYNC_BRIDGE_PG_URL, refused unless the driver will
 * verify the server certificate and host name (#3024, G3: every client asserts
 * sslmode=verify-full).
 *
 * The rules are stricter than node-postgres so that the two never read the
 * same string differently:
 * - pg-connection-string 2.14.0 runs encodeURI over a string that holds a
 *   space or a malformed percent escape, then restores only digit-digit
 *   escapes. On that path an encoded name such as ssl%6Dode stays literal, the
 *   driver finds no sslmode and connects without TLS. A URL with a space, a
 *   control character (the URL parser silently drops tabs and newlines) or a
 *   malformed percent escape is therefore refused.
 * - Parameter names, and the sslmode value, are compared exactly as written: a
 *   percent- or plus-encoded name is not an allowed name, and an encoded
 *   verify-full is not verify-full. A repeated parameter is refused, because
 *   the driver keeps the last one.
 * - sslrootcert, sslcert and sslkey are read with fs.readFileSync relative to
 *   the working directory. Only an absolute path is accepted; libpq's
 *   sslrootcert=system has no meaning to node-postgres.
 * - With sslmode=verify-full node-postgres passes no rejectUnauthorized to
 *   tls.connect, so NODE_TLS_REJECT_UNAUTHORIZED=0 in the environment would
 *   turn certificate checks off for the whole process. It is refused too.
 *
 * These rules are a deliberate copy of verifiedPgUrlFromEnv in
 * apps/migration-compare/src/sql/pg-url.ts, because the two workspaces never
 * import each other. Change both together; a shared package is a later
 * refactor. test/pg-url-copy.test.ts reads that file as text and fails when the
 * shared constants or the order of the shared checks differ, and ci.yml and
 * pre-push run it when either file changes. The bridge adds a single host and
 * an explicit database.
 *
 * Only parseConfig, the CLI path, applies these rules. The real-Postgres tier
 * (test:pg) still bypasses parseConfig: test/pg/applier.pg.test.ts passes
 * SYNC_BRIDGE_TEST_PG_URL straight to createPgSqlClient, so the plaintext
 * local tier needs no escape and no setting skips this check.
 */
function parsePgUrl(env: Readonly<Record<string, string | undefined>>): PgTarget {
  const url = env[PG_ENV]?.trim() ?? "";
  if (url === "") throw new ConfigError("PG_URL_MISSING", `${PG_ENV} is not set`);
  const match = PG_SHAPE.exec(url);
  if (match === null) {
    throw new ConfigError("PG_URL_INVALID", `${PG_ENV} is not a postgres:// or postgresql:// connection string without a fragment (value not echoed)`);
  }
  if (SPACE_OR_CONTROL.test(url) || MALFORMED_ESCAPE.test(url)) {
    throw new ConfigError(
      "PG_URL_INVALID",
      `${PG_ENV} has a space, a control character or a malformed percent escape; percent-encode it (value not echoed)`,
    );
  }
  const hosts = normalizeHosts(match[2]!, 5432);
  if (hosts === null || hosts.length !== 1) {
    throw new ConfigError("PG_URL_INVALID", `${PG_ENV} must name exactly one host the bridge can read (value not echoed)`);
  }
  const database = decodeDatabase(match[3]);
  if (database === null || database === "" || !DATABASE_NAME.test(database)) {
    throw new ConfigError("PG_URL_INVALID", `${PG_ENV} must name a database in its path (letters, digits, '_' and '-' only; value not echoed)`);
  }
  // Split as written: a name is never decoded, so it cannot differ from the
  // name the driver reads. Empty pairs are skipped, as URLSearchParams does.
  const params = new Map<string, string>();
  for (const pair of (match[4] ?? "").slice(1).split("&")) {
    if (pair === "") continue;
    const equals = pair.indexOf("=");
    const name = equals === -1 ? pair : pair.slice(0, equals);
    const rawValue = equals === -1 ? "" : pair.slice(equals + 1);
    if (!PG_PARAMETERS.has(name)) {
      throw new ConfigError(
        "PG_URL_INVALID",
        `${PG_ENV} has a query parameter the bridge does not accept (only ${[...PG_PARAMETERS].join(", ")}, written unencoded; value not echoed)`,
      );
    }
    // node-postgres keeps the last of a repeated parameter. The name is one of
    // the allowed five, so it is safe to print.
    if (params.has(name)) throw new ConfigError("PG_URL_INVALID", `${PG_ENV} repeats the ${name} parameter`);
    params.set(name, rawValue);
  }
  if (params.get("sslmode") !== "verify-full") {
    throw new ConfigError("PG_URL_SSLMODE", `${PG_ENV} must set sslmode=verify-full, so the server certificate and host name are verified`);
  }
  for (const [name, rawValue] of params) {
    if (!PG_FILE_PARAMETERS.has(name)) continue;
    // Decoded the way the driver decodes a value: no malformed escape and no
    // space reach this point, so both read the same path.
    const path = new URLSearchParams(`v=${rawValue}`).get("v") ?? "";
    if (!isAbsolute(path)) {
      throw new ConfigError(
        "PG_URL_INVALID",
        `${PG_ENV} sets ${name} to a path that is not absolute; node-postgres opens it relative to the working directory, and sslrootcert=system works only with libpq (value not echoed)`,
      );
    }
  }
  if (env[NODE_TLS_SWITCH] === "0") {
    throw new ConfigError(
      "PG_TLS_VERIFY_DISABLED",
      `${NODE_TLS_SWITCH}=0 turns off certificate verification for every TLS connection in this process; unset it so ${PG_ENV} is verified`,
    );
  }
  return withSecret({ fingerprint: fingerprint("postgresql", hosts, database) }, "url", url);
}

interface ParsedArgs {
  command: "init" | "run";
  archiveMetaPath: string | null;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  // Before anything else, so no later error can echo one.
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new ConfigError(
      "USAGE",
      `a connection string was passed as an argument (not echoed); the bridge reads ${MONGO_ENV} and ${PG_ENV} only`,
    );
  }
  // The bridge starts from a stored resume token or the archive-derived start,
  // never from "now" or any other operator-chosen point (plan §7.3).
  if (argv.some((arg) => arg.startsWith("--start"))) {
    throw new ConfigError(
      "START_NOW_REFUSED",
      "the bridge never takes a start point from argv; it resumes from its stored token or starts at the archive-meta oplog start",
    );
  }

  const [command, ...rest] = argv;
  if (command !== "init" && command !== "run") throw new ConfigError("USAGE", USAGE_TEXT);

  let archiveMetaPath: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (command !== "init" || flag !== "--archive-meta") {
      throw new ConfigError("USAGE", `unexpected argument for ${command} (not echoed). ${USAGE_TEXT}`);
    }
    let value: string | undefined = eq === -1 ? undefined : arg.slice(eq + 1);
    if (value === undefined) {
      const next = rest[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        index += 1;
      }
    }
    if (value === undefined || value === "") throw new ConfigError("USAGE", "--archive-meta needs a path");
    if (archiveMetaPath !== null) throw new ConfigError("USAGE", "--archive-meta was given more than once");
    archiveMetaPath = value;
  }
  if (command === "init" && archiveMetaPath === null) {
    throw new ConfigError("USAGE", "init needs --archive-meta <path>, the archive-meta/v1 file of the seeding archive");
  }
  return { command, archiveMetaPath };
}

/** argv first, so a usage refusal never depends on, or reads, the environment. */
export function parseConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): BridgeConfig {
  const args = parseArgs(argv);
  const mongo = parseMongoUri(env[MONGO_ENV]);
  const pg = parsePgUrl(env);
  return Object.freeze({ command: args.command, archiveMetaPath: args.archiveMetaPath, mongo, pg });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUint32(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= UINT32_MAX;
}

function readTs(value: unknown, field: string): OplogTs {
  if (!isRecord(value) || !isUint32(value.t) || !isUint32(value.i)) {
    throw new ConfigError("ARCHIVE_META_INVALID", `archive-meta oplog.${field} is not a {t, i} timestamp of two uint32 values`);
  }
  return { t: value.t, i: value.i };
}

/**
 * The stream bounds from an archive-meta/v1 file (packages/data-model
 * bin/archive-meta.ts): the start is oplog.first_ts (inclusive) and T0 is
 * oplog.last_ts (plan §6.1). An archive whose oplog is empty has null bounds;
 * its fallback start (the key's time minus 10 minutes) is out of scope here,
 * so it is refused.
 */
export function parseArchiveMeta(json: string): ArchiveBounds {
  let meta: unknown;
  try {
    meta = JSON.parse(json);
  } catch {
    // The parser's message quotes the input; it is never passed on.
    throw new ConfigError("ARCHIVE_META_INVALID", "the archive-meta file is not valid JSON");
  }
  if (!isRecord(meta) || meta.schema !== "archive-meta/v1") {
    throw new ConfigError("ARCHIVE_META_INVALID", "the archive-meta file is not archive-meta/v1");
  }
  const oplog = meta.oplog;
  if (!isRecord(oplog) || !("first_ts" in oplog) || !("last_ts" in oplog)) {
    throw new ConfigError("ARCHIVE_META_INVALID", "the archive-meta file has no oplog.first_ts and oplog.last_ts");
  }
  if (oplog.first_ts === null || oplog.last_ts === null) {
    throw new ConfigError(
      "ARCHIVE_OPLOG_EMPTY",
      "the archive's oplog is empty (null bounds); the empty-oplog fallback start is not supported, so take a fresh archive",
    );
  }
  const startAt = readTs(oplog.first_ts, "first_ts");
  const t0 = readTs(oplog.last_ts, "last_ts");
  if (compareTs(startAt, t0) > 0) {
    throw new ConfigError("ARCHIVE_META_INVALID", "archive-meta oplog.first_ts is after oplog.last_ts");
  }
  return { startAt, t0 };
}
