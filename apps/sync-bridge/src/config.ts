/**
 * The bridge configuration: the command from argv, the two targets from the
 * environment, and nothing else. `parseConfig` reads the commands main()
 * runs; `parseStatusConfig` reads the read-only `status` command
 * (src/status/status.ts), which bin/sync-bridge.ts dispatches before main(),
 * so main() refuses `status` as a usage error and can never run the bridge
 * for it.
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
 *
 * `parseWaitBarrierConfig` reads the read-only `wait-barrier` command
 * (src/flip/wait-command.ts), also dispatched before main(): it waits until
 * ops-run's sync-barrier is applied (plan §8 step 2). It reads
 * SYNC_BRIDGE_PG_URL only; the barrier id, operationTime, timeout and
 * database come from argv. The id is never printed.
 *
 * `parseReverseConfig` reads the reverse mirror's commands (#3016;
 * src/reverse/service.ts), which bin/sync-bridge.ts also dispatches before
 * main(): their own targets, SYNC_BRIDGE_REVERSE_MONGO_URI (bridge_reverse)
 * and SYNC_BRIDGE_REVERSE_PG_URL, under the same rules, so the reverse
 * service never holds the forward credentials and halts on its own. The
 * echo key's file path, SYNC_BRIDGE_ECHO_KEY_FILE, is a path only: the
 * service reads the key, and neither is ever printed.
 *
 * `parseFlipPgUrl` reads the flip/rollback CLI's Postgres URL (#3389;
 * bin/flip.ts, src/flip/cli.ts) from SYNC_BRIDGE_FLIP_PG_URL only, under the
 * same rules as SYNC_BRIDGE_PG_URL. That is the privileged planner credential
 * (3016-FD-EXEC): the CLI stays off src/main.ts and never reads the forward
 * or reverse URLs.
 *
 * The optional disposition register (#3020 B-1) is the same shape: paths
 * only, from SYNC_BRIDGE_REGISTER_FILE and SYNC_BRIDGE_HMAC_KEY_FILE, plus
 * SYNC_BRIDGE_REGISTER_STATUS (`signed` or `any`). Unset, applyDisposition
 * is not run. There is no default file. bin/sync-bridge.ts reads the files
 * before any client exists. Neither path, nor the key, is ever printed.
 * The D4 production runbook section 9 lists each of these as a credential
 * row (scripts/migration/test/d4-production-runbook.test.mjs).
 *
 * The optional canary plan (#3017 §7.4 withheld-event hook) is the same
 * path shape: SYNC_BRIDGE_CANARY_PLAN_FILE, the `canary plan` JSON. Unset,
 * every event applies. connect.ts loads it before any client exists. The
 * path is never printed. The hook exists only for `<database>.sync_canary`.
 */
import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import { compareTs, type OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { archiveStampFromKey } from "../../../scripts/migration/lib/archive-age.mjs";
import { BARRIER_ID_PATTERN, MAX_BARRIER_WAIT_MS } from "./flip/barrier.ts";

export type ConfigErrorCode =
  | "MONGO_URI_MISSING"
  | "MONGO_URI_INVALID"
  | "MONGO_URI_NO_DATABASE"
  | "MONGO_URI_SERVER_DATABASE"
  | "PG_URL_MISSING"
  | "PG_URL_INVALID"
  | "PG_URL_SSLMODE"
  | "PG_URL_POOLER"
  | "PG_TLS_VERIFY_DISABLED"
  | "START_NOW_REFUSED"
  | "ARCHIVE_META_INVALID"
  | "ARCHIVE_OPLOG_EMPTY"
  | "ARCHIVE_KEY_UNEXPECTED"
  | "ARCHIVE_KEY_INVALID"
  | "ECHO_KEY_FILE_MISSING"
  | "ECHO_KEY_FILE_INVALID"
  | "REGISTER_FILE_MISSING"
  | "REGISTER_FILE_INVALID"
  | "REGISTER_STATUS_INVALID"
  | "HMAC_KEY_FILE_INVALID"
  | "CANARY_PLAN_FILE_INVALID"
  | "PREOPEN_MARGIN_INVALID"
  | "PREOPEN_MARGIN_NOT_LOOPBACK"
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

export type Command = "init" | "run" | "clear-halt";

export type Environment = "preview" | "production";

/** 'signed' refuses any proposed row; 'any' is for synthetic runs. */
export type RegisterStatusMode = "signed" | "any";

/** The `clear-halt` arguments, each checked against its shape. */
export interface ClearHaltArgs {
  /** The halt code the operator expects the store to hold. */
  readonly reason: string;
  /** Who runs the clear, as the ledger names an operator. */
  readonly operator: string;
  readonly environment: Environment;
  /**
   * The plan_digest an earlier clear-halt printed, which the founder's
   * approval names (runbook section 12). A production clear refuses without
   * it; when given, the clear refuses unless the live plan has this digest.
   */
  readonly confirmPlanDigest?: string;
}

export interface BridgeConfig {
  readonly command: Command;
  /**
   * The archive-meta/v1 file for `init`, or `-` for stdin
   * (bin/sync-bridge.ts reads it); null otherwise.
   */
  readonly archiveMetaPath: string | null;
  /**
   * The seeding archive's final object key for `init`, needed only when the
   * archive's oplog is empty; null otherwise. Never printed.
   */
  readonly archiveKey: string | null;
  /** The `clear-halt` arguments; null for the other commands. */
  readonly clearHalt: ClearHaltArgs | null;
  readonly mongo: MongoTarget;
  readonly pg: PgTarget;
  /**
   * The absolute path of the disposition register export
   * (SYNC_BRIDGE_REGISTER_FILE). Null when unset, so applyDisposition is not
   * run. Non-enumerable, and never printed.
   */
  readonly registerFile: string | null;
  /**
   * The status gate for that file: `signed` (the default when a file is
   * set) or `any`. Null when no register file is set.
   */
  readonly registerStatus: RegisterStatusMode | null;
  /**
   * The absolute path of the HMAC key file (SYNC_BRIDGE_HMAC_KEY_FILE).
   * Null when unset. Required later, when any row is `hmac`. Non-enumerable,
   * and never printed.
   */
  readonly hmacKeyFile: string | null;
  /**
   * The absolute path of the canary plan (SYNC_BRIDGE_CANARY_PLAN_FILE).
   * Null when unset, so the withheld-event hook is off. Non-enumerable, and
   * never printed. connect.ts loads it before any client exists.
   */
  readonly canaryPlanFile: string | null;
  /**
   * Loopback-only 0-second pre-open margin
   * (`SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS=0`). Unset in production.
   * Non-enumerable, and never printed.
   */
  readonly preopenMarginSeconds?: 0;
}

/** The `status` arguments (src/status/status.ts), each checked against its shape. */
export interface StatusArgs {
  /** One JSON object on stdout instead of the text lines. */
  readonly json: boolean;
  /** Wait until the lag is 0 s. */
  readonly waitLagZero: boolean;
  /** Wait until every change event at or before this clusterTime is committed; null for no such wait. */
  readonly waitPast: OplogTs | null;
  /** The longest a wait may take, in seconds: set exactly when a wait is. */
  readonly timeoutSeconds: number | null;
}

export interface StatusConfig {
  readonly command: "status";
  readonly status: StatusArgs;
  readonly mongo: MongoTarget;
  readonly pg: PgTarget;
}

/** The `wait-barrier` arguments: the barrier ops-run printed, a bound, and the application database. */
export interface WaitBarrierArgs {
  readonly json: boolean;
  /** The Mongo database that holds `sync_barrier` (founder fact #3177 Q4). */
  readonly database: string;
  /** From `--operation-time`, the printed `operation_time`. */
  readonly clusterTime: OplogTs;
  /** The longest the wait may take, in seconds: 1 to MAX_BARRIER_WAIT_MS / 1000. */
  readonly timeoutSeconds: number;
  /**
   * The barrier document's `_id` (`applied: barrier_id ...`). Non-enumerable,
   * so JSON.stringify and inspect of the args never show it.
   */
  readonly id: string;
}

export interface WaitBarrierConfig {
  readonly command: "wait-barrier";
  readonly waitBarrier: WaitBarrierArgs;
  readonly pg: PgTarget;
}

/** The reverse mirror's commands (src/reverse/service.ts). */
export type ReverseCommand = "reverse-init" | "reverse-run" | "reverse-clear-halt";

/** The `reverse-clear-halt` arguments, each checked against its shape: the forward clear-halt's flags. */
export interface ReverseClearHaltArgs {
  /**
   * The stored halt's reason as sync.mirror_consumer holds it: its code, or
   * its code, a dot and its detail (mongo-write-failed.11000).
   */
  readonly reason: string;
  readonly operator: string;
  readonly environment: Environment;
  /** The plan_digest an earlier run printed, which the founder approved; required on production. */
  readonly confirmPlanDigest?: string;
}

export interface ReverseConfig {
  readonly command: ReverseCommand;
  /** The `reverse-clear-halt` arguments; null for the other commands. */
  readonly clearHalt: ReverseClearHaltArgs | null;
  /**
   * The bridge_reverse target, from SYNC_BRIDGE_REVERSE_MONGO_URI; null for
   * reverse-init, which touches Postgres only and never reads the variable.
   */
  readonly mongo: MongoTarget | null;
  /** From SYNC_BRIDGE_REVERSE_PG_URL. */
  readonly pg: PgTarget;
  /**
   * The absolute path of the echo key file (SYNC_BRIDGE_ECHO_KEY_FILE): the
   * keyed paths hash of the consumer's write intents, which reverse-clear-halt's
   * re-plan computes too. Null for reverse-init. Non-enumerable, and never
   * printed.
   */
  readonly echoKeyFile: string | null;
}

/**
 * How the start was derived: from the archive's own oplog bounds, or, for an
 * archive whose oplog is empty, from its key's time (plan §6.1).
 */
export type StartMode = "archive-oplog" | "empty-oplog-fallback";

export interface ArchiveBounds {
  /**
   * The inclusive stream start (plan §6.1): archive-meta oplog.first_ts, or
   * the archive key's time minus 10 minutes under the fallback.
   */
  readonly startAt: OplogTs;
  /** T0, the snapshot point: archive-meta oplog.last_ts, or the start under the fallback. */
  readonly t0: OplogTs;
  readonly mode: StartMode;
}

export const MONGO_ENV = "SYNC_BRIDGE_MONGO_URI";
const PG_ENV = "SYNC_BRIDGE_PG_URL";
const REVERSE_MONGO_ENV = "SYNC_BRIDGE_REVERSE_MONGO_URI";
const REVERSE_PG_ENV = "SYNC_BRIDGE_REVERSE_PG_URL";
/** The flip/rollback planners' privileged Postgres URL (bin/flip.ts, #3389). */
export const FLIP_PG_ENV = "SYNC_BRIDGE_FLIP_PG_URL";
const ECHO_KEY_ENV = "SYNC_BRIDGE_ECHO_KEY_FILE";
const REGISTER_FILE_ENV = "SYNC_BRIDGE_REGISTER_FILE";
const REGISTER_STATUS_ENV = "SYNC_BRIDGE_REGISTER_STATUS";
const HMAC_KEY_FILE_ENV = "SYNC_BRIDGE_HMAC_KEY_FILE";
const CANARY_PLAN_FILE_ENV = "SYNC_BRIDGE_CANARY_PLAN_FILE";
const PREOPEN_MARGIN_ENV = "SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

const USAGE_TEXT =
  "usage: sync-bridge init --archive-meta <path|-> [--archive-key <key>] | sync-bridge run | " +
  "sync-bridge clear-halt --reason <code> --operator <name> --environment <preview|production> " +
  "[--confirm-plan-digest <plan_digest>] | " +
  "sync-bridge status [--json] [--wait-lag-zero] [--wait-past <Timestamp(t, i)|t:i>] [--timeout <seconds>] " +
  `(connection strings come from ${MONGO_ENV} and ${PG_ENV} only) | ` +
  "sync-bridge wait-barrier --id <barrier_id> --operation-time <Timestamp(t, i)|t:i> --timeout <seconds> --database <name> [--json] " +
  `(connection string comes from ${PG_ENV} only) | ` +
  "sync-bridge reverse-init | sync-bridge reverse-run | sync-bridge reverse-clear-halt --reason <code>[.<detail>] --operator <name> " +
  `--environment <preview|production> [--confirm-plan-digest <plan_digest>] (from ${REVERSE_MONGO_ENV} and ${REVERSE_PG_ENV} only)`;

/** Why a pooler is refused, by the variable that names it. */
const POOLER_WHY: Readonly<Record<string, string>> = {
  [PG_ENV]: "the writer lock needs a direct connection",
  [REVERSE_PG_ENV]:
    "the reverse mirror reads its state and the outbox age outside its batches, which a pooler may serve from another backend or a cache, so it needs a direct connection too",
  [FLIP_PG_ENV]:
    "the flip planner takes the sync.checkpoint row lock and applies grants in one session, so it needs a direct connection",
};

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
/** The code shape src/main.ts prints and the store holds as a reason. */
const REASON = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** An operator name as the ledger and ops-run write it. */
export const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const ENVIRONMENTS: readonly string[] = ["preview", "production"];
/** A plan digest as clear-halt prints it: 16 lowercase hex characters. */
const PLAN_DIGEST = /^[0-9a-f]{16}$/;
/** A reverse halt's reason, as src/reverse/state.ts stores and compares it: a ReverseError code, then a dot and the detail. */
const REVERSE_REASON = /^[a-z][a-z0-9-]{0,63}(?:\.[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;
/**
 * A clusterTime for --wait-past: Timestamp(t, i) as the bridge prints it, or
 * t:i, each a decimal uint32 without a sign or a leading zero.
 */
const WAIT_PAST = /^(?:Timestamp\(\s*(0|[1-9][0-9]{0,9})\s*,\s*(0|[1-9][0-9]{0,9})\s*\)|(0|[1-9][0-9]{0,9}):(0|[1-9][0-9]{0,9}))$/;
/** --timeout: whole seconds, at least 1. */
const TIMEOUT = /^[1-9][0-9]{0,6}$/;
/** Seven days: a catch-up from an archive near the 48 h window fits well inside it. */
const MAX_TIMEOUT_SECONDS = 604_800;
/**
 * Known connection-pooler endpoints (#3020, #3012): PgBouncer's port 6432
 * (PlanetScale's local and dedicated primary bouncers), a host label ending in
 * "-pooler" (Neon's pooled endpoint) or equal to "pooler" (Supabase's shared
 * pooler), and the *.hyperdrive.local hosts a Cloudflare Hyperdrive binding
 * hands a Worker. A transaction pooler runs consecutive statements on
 * different server backends, so the writer lock and its owner marker would not
 * stay with the session that took them. Not exhaustive: the lock's own check
 * (pg_locks on its session, plus the owner marker) is the tripwire behind it.
 */
const POOLER_PORT = "6432";
const POOLER_HOST_SUFFIX = ".hyperdrive.local";
/** Plan §6.1: an empty-oplog archive starts this long before its key's time. */
const FALLBACK_LEAD_SECONDS = 600;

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

/** Whether a normalised, lower-cased `host:port` is a known pooler endpoint. */
function isPoolerEndpoint(hostPort: string): boolean {
  const colon = hostPort.lastIndexOf(":");
  const host = hostPort.slice(0, colon);
  if (hostPort.slice(colon + 1) === POOLER_PORT || host.endsWith(POOLER_HOST_SUFFIX)) return true;
  return host.split(".").some((label) => label === "pooler" || label.endsWith("-pooler"));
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

/** Host name of a normalised `host:port` or `[ipv6]:port`, never printed. */
function hostnameOf(hostPort: string): string {
  if (hostPort.startsWith("[")) {
    const end = hostPort.indexOf("]");
    return end === -1 ? hostPort : hostPort.slice(1, end);
  }
  const colon = hostPort.lastIndexOf(":");
  return colon === -1 ? hostPort : hostPort.slice(0, colon);
}

function hostsOf(raw: string, shape: RegExp, defaultPort: number | null): string[] {
  const match = shape.exec(raw.trim());
  if (match === null) return [];
  return normalizeHosts(match[2]!, defaultPort) ?? [];
}

/**
 * SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS may only be unset or exactly `"0"`, and
 * `"0"` only when every Mongo and Postgres host is loopback. The value is
 * never echoed.
 */
function parsePreopenMargin(
  env: Readonly<Record<string, string | undefined>>,
  mongoUri: string,
  pgUrl: string,
): 0 | undefined {
  const raw = env[PREOPEN_MARGIN_ENV]?.trim() ?? "";
  if (raw === "") return undefined;
  if (raw !== "0") {
    throw new ConfigError(
      "PREOPEN_MARGIN_INVALID",
      `${PREOPEN_MARGIN_ENV} may only be 0, and only on loopback hosts (value not echoed)`,
    );
  }
  const mongoHosts = hostsOf(mongoUri, MONGO_SHAPE, 27017).map(hostnameOf);
  const pgHosts = hostsOf(pgUrl, PG_SHAPE, 5432).map(hostnameOf);
  const hosts = [...mongoHosts, ...pgHosts];
  if (hosts.length === 0 || hosts.some((host) => !LOOPBACK_HOSTS.has(host))) {
    throw new ConfigError(
      "PREOPEN_MARGIN_NOT_LOOPBACK",
      `${PREOPEN_MARGIN_ENV}=0 is only for loopback Mongo and Postgres hosts (127.0.0.1, localhost, ::1; value not echoed)`,
    );
  }
  return 0;
}

function parseMongoUri(raw: string | undefined, variable: string = MONGO_ENV): MongoTarget {
  const uri = raw?.trim() ?? "";
  if (uri === "") throw new ConfigError("MONGO_URI_MISSING", `${variable} is not set`);
  const match = MONGO_SHAPE.exec(uri);
  if (match === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${variable} is not a mongodb:// or mongodb+srv:// connection string (value not echoed)`);
  }
  const scheme = match[1]!.toLowerCase();
  const hosts = normalizeHosts(match[2]!, scheme === "mongodb" ? 27017 : null);
  if (hosts === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${variable} has a host list the bridge cannot read (value not echoed)`);
  }
  const database = decodeDatabase(match[3]);
  if (database === null) {
    throw new ConfigError("MONGO_URI_INVALID", `${variable} has a database name that is not valid percent-encoding (value not echoed)`);
  }
  if (database === "") {
    throw new ConfigError("MONGO_URI_NO_DATABASE", `${variable} names no database; the bridge needs an explicit /<database> in the path`);
  }
  if (!DATABASE_NAME.test(database)) {
    throw new ConfigError("MONGO_URI_INVALID", `${variable} names a database the bridge does not accept (letters, digits, '_' and '-' only; value not echoed)`);
  }
  if (SERVER_DATABASES.has(database)) {
    throw new ConfigError("MONGO_URI_SERVER_DATABASE", `${variable} names the server database ${database}; name the application database instead`);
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
 * an explicit database, and refuses known connection-pooler endpoints
 * (PG_URL_POOLER), because the writer lock needs one server session.
 *
 * Only parseConfig, the CLI path, applies these rules. The real-Postgres tier
 * (test:pg) still bypasses parseConfig: test/pg/applier.pg.test.ts passes
 * SYNC_BRIDGE_TEST_PG_URL straight to createPgSqlClient, so the plaintext
 * local tier needs no escape and no setting skips this check.
 */
function parsePgUrl(env: Readonly<Record<string, string | undefined>>, variable: string = PG_ENV): PgTarget {
  const url = env[variable]?.trim() ?? "";
  if (url === "") throw new ConfigError("PG_URL_MISSING", `${variable} is not set`);
  const match = PG_SHAPE.exec(url);
  if (match === null) {
    throw new ConfigError("PG_URL_INVALID", `${variable} is not a postgres:// or postgresql:// connection string without a fragment (value not echoed)`);
  }
  if (SPACE_OR_CONTROL.test(url) || MALFORMED_ESCAPE.test(url)) {
    throw new ConfigError(
      "PG_URL_INVALID",
      `${variable} has a space, a control character or a malformed percent escape; percent-encode it (value not echoed)`,
    );
  }
  const hosts = normalizeHosts(match[2]!, 5432);
  if (hosts === null || hosts.length !== 1) {
    throw new ConfigError("PG_URL_INVALID", `${variable} must name exactly one host the bridge can read (value not echoed)`);
  }
  // The bridge's own rule, not part of the copy: the writer lock lives in one
  // server session (src/state/writer-lock.ts), and the reverse mirror's state
  // and outbox reads must not come from a pooler (POOLER_WHY).
  if (isPoolerEndpoint(hosts[0]!)) {
    throw new ConfigError(
      "PG_URL_POOLER",
      `${variable} names a connection pooler (port ${POOLER_PORT}, a pooler host or a Hyperdrive host); ${POOLER_WHY[variable] ?? POOLER_WHY[PG_ENV]}, port 5432 on PlanetScale (value not echoed)`,
    );
  }
  const database = decodeDatabase(match[3]);
  if (database === null || database === "" || !DATABASE_NAME.test(database)) {
    throw new ConfigError("PG_URL_INVALID", `${variable} must name a database in its path (letters, digits, '_' and '-' only; value not echoed)`);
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
        `${variable} has a query parameter the bridge does not accept (only ${[...PG_PARAMETERS].join(", ")}, written unencoded; value not echoed)`,
      );
    }
    // node-postgres keeps the last of a repeated parameter. The name is one of
    // the allowed five, so it is safe to print.
    if (params.has(name)) throw new ConfigError("PG_URL_INVALID", `${variable} repeats the ${name} parameter`);
    params.set(name, rawValue);
  }
  if (params.get("sslmode") !== "verify-full") {
    throw new ConfigError("PG_URL_SSLMODE", `${variable} must set sslmode=verify-full, so the server certificate and host name are verified`);
  }
  for (const [name, rawValue] of params) {
    if (!PG_FILE_PARAMETERS.has(name)) continue;
    // Decoded the way the driver decodes a value: no malformed escape and no
    // space reach this point, so both read the same path.
    const path = new URLSearchParams(`v=${rawValue}`).get("v") ?? "";
    if (!isAbsolute(path)) {
      throw new ConfigError(
        "PG_URL_INVALID",
        `${variable} sets ${name} to a path that is not absolute; node-postgres opens it relative to the working directory, and sslrootcert=system works only with libpq (value not echoed)`,
      );
    }
  }
  if (env[NODE_TLS_SWITCH] === "0") {
    throw new ConfigError(
      "PG_TLS_VERIFY_DISABLED",
      `${NODE_TLS_SWITCH}=0 turns off certificate verification for every TLS connection in this process; unset it so ${variable} is verified`,
    );
  }
  return withSecret({ fingerprint: fingerprint("postgresql", hosts, database) }, "url", url);
}

interface ParsedArgs {
  command: Command;
  archiveMetaPath: string | null;
  archiveKey: string | null;
  clearHalt: ClearHaltArgs | null;
}

/**
 * The flags each command takes. Every flag takes one value, except a switch,
 * which takes none, and may appear once.
 */
const FLAGS: Readonly<Record<Command, readonly string[]>> = {
  init: ["--archive-meta", "--archive-key"],
  run: [],
  "clear-halt": ["--reason", "--operator", "--environment", "--confirm-plan-digest"],
};

const STATUS_FLAGS: readonly string[] = ["--json", "--wait-lag-zero", "--wait-past", "--timeout"];

const WAIT_BARRIER_FLAGS: readonly string[] = ["--id", "--operation-time", "--timeout", "--database", "--json"];

/** The reverse commands' flags, read by the same rules. */
const REVERSE_FLAGS: Readonly<Record<ReverseCommand, readonly string[]>> = {
  "reverse-init": [],
  "reverse-run": [],
  "reverse-clear-halt": ["--reason", "--operator", "--environment", "--confirm-plan-digest"],
};

const REVERSE_COMMANDS = Object.keys(REVERSE_FLAGS) as ReverseCommand[];

type FlagCommand = Command | "status" | "wait-barrier" | ReverseCommand;

/** Whether argv[0] names a reverse command, which bin/sync-bridge.ts sends to src/reverse/service.ts, never to main(). */
export function isReverseCommand(value: string | undefined): value is ReverseCommand {
  return value !== undefined && (REVERSE_COMMANDS as string[]).includes(value);
}

/** Whether argv[0] is `wait-barrier`, which bin/sync-bridge.ts sends to src/flip/wait-command.ts, never to main(). */
export function isWaitBarrierCommand(value: string | undefined): value is "wait-barrier" {
  return value === "wait-barrier";
}

function flagsOf(command: FlagCommand): readonly string[] {
  switch (command) {
    case "status":
      return STATUS_FLAGS;
    case "wait-barrier":
      return WAIT_BARRIER_FLAGS;
    case "reverse-init":
    case "reverse-run":
    case "reverse-clear-halt":
      return REVERSE_FLAGS[command];
    case "init":
    case "run":
    case "clear-halt":
      return FLAGS[command];
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}

/** The flags that take no value. */
const SWITCHES: ReadonlySet<string> = new Set(["--json", "--wait-lag-zero"]);

const COMMANDS = Object.keys(FLAGS) as Command[];

function isCommand(value: string | undefined): value is Command {
  return value !== undefined && (COMMANDS as string[]).includes(value);
}

/**
 * Flag to value, every flag one the command takes, each at most once; a
 * switch maps to "". Values are never echoed.
 */
function readFlags(command: FlagCommand, rest: readonly string[]): Map<string, string> {
  const allowed = flagsOf(command);
  const values = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (!allowed.includes(flag)) {
      throw new ConfigError("USAGE", `unexpected argument for ${command} (not echoed). ${USAGE_TEXT}`);
    }
    // The flag is one the command takes, so it is safe to print.
    if (SWITCHES.has(flag)) {
      if (eq !== -1) throw new ConfigError("USAGE", `${flag} takes no value`);
      if (values.has(flag)) throw new ConfigError("USAGE", `${flag} was given more than once`);
      values.set(flag, "");
      continue;
    }
    let value: string | undefined = eq === -1 ? undefined : arg.slice(eq + 1);
    if (value === undefined) {
      const next = rest[index + 1];
      if (next !== undefined && !next.startsWith("--")) {
        value = next;
        index += 1;
      }
    }
    // The flag is one of FLAGS, so it is safe to print.
    if (value === undefined || value === "") throw new ConfigError("USAGE", `${flag} needs a value`);
    if (values.has(flag)) throw new ConfigError("USAGE", `${flag} was given more than once`);
    values.set(flag, value);
  }
  return values;
}

function parseClearHalt(values: ReadonlyMap<string, string>, command: "clear-halt" | "reverse-clear-halt" = "clear-halt"): ClearHaltArgs {
  const reason = values.get("--reason");
  const operator = values.get("--operator");
  const environment = values.get("--environment");
  if (reason === undefined || operator === undefined || environment === undefined) {
    throw new ConfigError("USAGE", `${command} needs --reason <code>, --operator <name> and --environment <preview|production>`);
  }
  if (command === "clear-halt" && !REASON.test(reason)) {
    throw new ConfigError("USAGE", "--reason must be the stored halt code: letters, digits, '.', '_' and '-', at most 64 (value not echoed)");
  }
  if (command === "reverse-clear-halt" && !REVERSE_REASON.test(reason)) {
    throw new ConfigError(
      "USAGE",
      "--reason must be the stored halt's reason: its lowercase code, or its code, a dot and its detail, such as mongo-write-failed.11000 (value not echoed)",
    );
  }
  if (!OPERATOR.test(operator)) {
    throw new ConfigError("USAGE", "--operator must be lowercase letters, digits, '.', '_' and '-', at most 64 (value not echoed)");
  }
  if (!ENVIRONMENTS.includes(environment)) {
    throw new ConfigError("USAGE", "--environment must be preview or production (value not echoed)");
  }
  const confirmPlanDigest = values.get("--confirm-plan-digest");
  if (confirmPlanDigest !== undefined && !PLAN_DIGEST.test(confirmPlanDigest)) {
    throw new ConfigError("USAGE", "--confirm-plan-digest must be the 16 hex characters printed as plan_digest (value not echoed)");
  }
  return Object.freeze({
    reason,
    operator,
    environment: environment as Environment,
    ...(confirmPlanDigest === undefined ? {} : { confirmPlanDigest }),
  });
}

function namedVariables(variables: readonly string[]): string {
  return variables.length === 1 ? variables[0]! : `${variables[0]} and ${variables[1]}`;
}

/** The refusals every command applies to argv before anything else; the message names the variables the command reads. */
function guardArgv(argv: readonly string[], variables: readonly string[] = [MONGO_ENV, PG_ENV]): void {
  // Before anything else, so no later error can echo one.
  if (argv.some((arg) => CONNECTION_STRING.test(arg))) {
    throw new ConfigError(
      "USAGE",
      `a connection string was passed as an argument (not echoed); the bridge reads ${namedVariables(variables)} only`,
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
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  guardArgv(argv);
  const [command, ...rest] = argv;
  if (!isCommand(command)) throw new ConfigError("USAGE", USAGE_TEXT);
  const values = readFlags(command, rest);

  if (command === "clear-halt") {
    return { command, archiveMetaPath: null, archiveKey: null, clearHalt: parseClearHalt(values) };
  }
  const archiveMetaPath = values.get("--archive-meta") ?? null;
  if (command === "init" && archiveMetaPath === null) {
    throw new ConfigError("USAGE", "init needs --archive-meta <path>, the archive-meta/v1 file of the seeding archive");
  }
  return { command, archiveMetaPath, archiveKey: values.get("--archive-key") ?? null, clearHalt: null };
}

/**
 * The optional disposition register's paths: absolute, or unset. A status or
 * HMAC key without a register file is refused, so a half-config cannot start.
 * The files themselves are read later, before any client exists.
 */
function parseRegisterConfig(env: Readonly<Record<string, string | undefined>>): {
  readonly registerFile: string | null;
  readonly registerStatus: RegisterStatusMode | null;
  readonly hmacKeyFile: string | null;
} {
  const registerFile = env[REGISTER_FILE_ENV]?.trim() ?? "";
  const statusRaw = env[REGISTER_STATUS_ENV]?.trim() ?? "";
  const hmacKeyFile = env[HMAC_KEY_FILE_ENV]?.trim() ?? "";
  if (registerFile === "") {
    if (statusRaw !== "") {
      throw new ConfigError(
        "REGISTER_FILE_MISSING",
        `${REGISTER_STATUS_ENV} is set, but ${REGISTER_FILE_ENV} is not; the status gate applies only with a register file`,
      );
    }
    if (hmacKeyFile !== "") {
      throw new ConfigError(
        "REGISTER_FILE_MISSING",
        `${HMAC_KEY_FILE_ENV} is set, but ${REGISTER_FILE_ENV} is not; the HMAC key applies only with a register file`,
      );
    }
    return { registerFile: null, registerStatus: null, hmacKeyFile: null };
  }
  if (!isAbsolute(registerFile)) {
    throw new ConfigError(
      "REGISTER_FILE_INVALID",
      `${REGISTER_FILE_ENV} must be an absolute file path (value not echoed)`,
    );
  }
  let registerStatus: RegisterStatusMode = "signed";
  if (statusRaw !== "") {
    if (statusRaw !== "signed" && statusRaw !== "any") {
      throw new ConfigError(
        "REGISTER_STATUS_INVALID",
        `${REGISTER_STATUS_ENV} must be signed or any (value not echoed)`,
      );
    }
    registerStatus = statusRaw;
  }
  if (hmacKeyFile !== "" && !isAbsolute(hmacKeyFile)) {
    throw new ConfigError(
      "HMAC_KEY_FILE_INVALID",
      `${HMAC_KEY_FILE_ENV} must be an absolute file path (value not echoed)`,
    );
  }
  return {
    registerFile,
    registerStatus,
    hmacKeyFile: hmacKeyFile === "" ? null : hmacKeyFile,
  };
}

/**
 * The optional canary plan path: absolute, or unset. The file is read later,
 * before any client exists. The path is never printed.
 */
function parseCanaryPlanConfig(env: Readonly<Record<string, string | undefined>>): {
  readonly canaryPlanFile: string | null;
} {
  const canaryPlanFile = env[CANARY_PLAN_FILE_ENV]?.trim() ?? "";
  if (canaryPlanFile === "") return { canaryPlanFile: null };
  if (!isAbsolute(canaryPlanFile)) {
    throw new ConfigError(
      "CANARY_PLAN_FILE_INVALID",
      `${CANARY_PLAN_FILE_ENV} must be an absolute file path (value not echoed)`,
    );
  }
  return { canaryPlanFile };
}

/** argv first, so a usage refusal never depends on, or reads, the environment. */
export function parseConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): BridgeConfig {
  const args = parseArgs(argv);
  const mongo = parseMongoUri(env[MONGO_ENV]);
  const pg = parsePgUrl(env);
  const register = parseRegisterConfig(env);
  const canary = parseCanaryPlanConfig(env);
  const preopenMarginSeconds = parsePreopenMargin(env, mongo.uri, pg.url);
  const config: BridgeConfig = {
    command: args.command,
    archiveMetaPath: args.archiveMetaPath,
    archiveKey: args.archiveKey,
    clearHalt: args.clearHalt,
    mongo,
    pg,
    registerStatus: register.registerStatus,
    registerFile: register.registerFile,
    hmacKeyFile: register.hmacKeyFile,
    canaryPlanFile: canary.canaryPlanFile,
  };
  Object.defineProperty(config, "registerFile", { value: register.registerFile, enumerable: false });
  Object.defineProperty(config, "hmacKeyFile", { value: register.hmacKeyFile, enumerable: false });
  Object.defineProperty(config, "canaryPlanFile", { value: canary.canaryPlanFile, enumerable: false });
  if (preopenMarginSeconds === 0) {
    Object.defineProperty(config, "preopenMarginSeconds", { value: 0, enumerable: false });
  }
  return Object.freeze(config);
}

/** A clusterTime from --wait-past or --operation-time; the value is never echoed. */
function parseWaitPast(value: string, flag: "--wait-past" | "--operation-time" = "--wait-past"): OplogTs {
  const match = WAIT_PAST.exec(value);
  const t = Number(match?.[1] ?? match?.[3]);
  const i = Number(match?.[2] ?? match?.[4]);
  if (match === null || !isUint32(t) || !isUint32(i)) {
    throw new ConfigError("USAGE", `${flag} must be a clusterTime, Timestamp(<t>, <i>) or <t>:<i>, each a uint32 (value not echoed)`);
  }
  return { t, i };
}

function parseStatusArgs(argv: readonly string[]): StatusArgs {
  guardArgv(argv);
  const [command, ...rest] = argv;
  if (command !== "status") throw new ConfigError("USAGE", USAGE_TEXT);
  const values = readFlags(command, rest);
  const waitLagZero = values.has("--wait-lag-zero");
  const pastValue = values.get("--wait-past");
  const waitPast = pastValue === undefined ? null : parseWaitPast(pastValue);
  const timeoutValue = values.get("--timeout");
  const waiting = waitLagZero || waitPast !== null;
  // A wait always ends: it needs a timeout, and a timeout needs a wait.
  if (waiting && timeoutValue === undefined) {
    throw new ConfigError("USAGE", "--wait-lag-zero and --wait-past need --timeout <seconds>, so the wait always ends");
  }
  if (!waiting && timeoutValue !== undefined) {
    throw new ConfigError("USAGE", "--timeout is only for --wait-lag-zero or --wait-past");
  }
  let timeoutSeconds: number | null = null;
  if (timeoutValue !== undefined) {
    timeoutSeconds = TIMEOUT.test(timeoutValue) ? Number(timeoutValue) : 0;
    if (timeoutSeconds < 1 || timeoutSeconds > MAX_TIMEOUT_SECONDS) {
      throw new ConfigError("USAGE", `--timeout must be whole seconds from 1 to ${MAX_TIMEOUT_SECONDS} (value not echoed)`);
    }
  }
  return Object.freeze({ json: values.has("--json"), waitLagZero, waitPast, timeoutSeconds });
}

/** The `status` command's configuration: argv first, then the same environment rules as parseConfig. */
export function parseStatusConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): StatusConfig {
  const status = parseStatusArgs(argv);
  const mongo = parseMongoUri(env[MONGO_ENV]);
  const pg = parsePgUrl(env);
  return Object.freeze({ command: "status", status, mongo, pg });
}

const MAX_BARRIER_WAIT_SECONDS = MAX_BARRIER_WAIT_MS / 1000;

function parseWaitBarrierArgs(argv: readonly string[]): WaitBarrierArgs {
  guardArgv(argv, [PG_ENV]);
  const [command, ...rest] = argv;
  if (command !== "wait-barrier") throw new ConfigError("USAGE", USAGE_TEXT);
  const values = readFlags(command, rest);
  const id = values.get("--id");
  const operationTime = values.get("--operation-time");
  const timeoutValue = values.get("--timeout");
  const database = values.get("--database");
  if (id === undefined || operationTime === undefined || timeoutValue === undefined || database === undefined) {
    throw new ConfigError(
      "USAGE",
      "wait-barrier needs --id <barrier_id>, --operation-time <Timestamp(t, i)|t:i>, --timeout <seconds> and --database <name>",
    );
  }
  if (!BARRIER_ID_PATTERN.test(id)) {
    throw new ConfigError("USAGE", "--id must be the barrier_id ops-run printed (value not echoed)");
  }
  const clusterTime = parseWaitPast(operationTime, "--operation-time");
  if (clusterTime.t === 0) {
    throw new ConfigError(
      "USAGE",
      "--operation-time must be a clusterTime, Timestamp(<t>, <i>) or <t>:<i>, each a uint32 (value not echoed)",
    );
  }
  const timeoutSeconds = TIMEOUT.test(timeoutValue) ? Number(timeoutValue) : 0;
  if (timeoutSeconds < 1 || timeoutSeconds > MAX_BARRIER_WAIT_SECONDS) {
    throw new ConfigError("USAGE", `--timeout must be whole seconds from 1 to ${MAX_BARRIER_WAIT_SECONDS} (value not echoed)`);
  }
  if (!DATABASE_NAME.test(database) || SERVER_DATABASES.has(database)) {
    throw new ConfigError("USAGE", "--database must name the application database that holds sync_barrier (value not echoed)");
  }
  return withSecret({ json: values.has("--json"), database, clusterTime, timeoutSeconds }, "id", id);
}

/** The `wait-barrier` command's configuration: argv first, then SYNC_BRIDGE_PG_URL only. */
export function parseWaitBarrierConfig(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): WaitBarrierConfig {
  const waitBarrier = parseWaitBarrierArgs(argv);
  const pg = parsePgUrl(env);
  return Object.freeze({ command: "wait-barrier", waitBarrier, pg });
}

/**
 * The flip/rollback CLI's Postgres target from SYNC_BRIDGE_FLIP_PG_URL only
 * (#3389). Same refusals as SYNC_BRIDGE_PG_URL (sslmode=verify-full, one host,
 * an explicit database, no pooler). The URL is never echoed.
 */
export function parseFlipPgUrl(env: Readonly<Record<string, string | undefined>>): PgTarget {
  return parsePgUrl(env, FLIP_PG_ENV);
}

/**
 * Optional Mongo target for dual-store CLIs (erasure-replay I9). Unset or blank
 * → null (Postgres-only scan). When set, the same refusals as parseConfig.
 * The URI is never echoed.
 */
export function parseOptionalMongoUri(
  env: Readonly<Record<string, string | undefined>>,
): MongoTarget | null {
  const raw = env[MONGO_ENV]?.trim() ?? "";
  if (raw === "") return null;
  return parseMongoUri(raw);
}

/**
 * The echo key file's path from SYNC_BRIDGE_ECHO_KEY_FILE: set and absolute,
 * since the service opens it relative to no working directory. The path is
 * never echoed; the service reads and checks the file itself.
 */
function parseEchoKeyFile(env: Readonly<Record<string, string | undefined>>): string {
  const path = env[ECHO_KEY_ENV]?.trim() ?? "";
  if (path === "") {
    throw new ConfigError(
      "ECHO_KEY_FILE_MISSING",
      `${ECHO_KEY_ENV} is not set; the reverse mirror records a keyed hash of every write it sends, and the key comes only from that file`,
    );
  }
  if (!isAbsolute(path)) throw new ConfigError("ECHO_KEY_FILE_INVALID", `${ECHO_KEY_ENV} must be an absolute file path (value not echoed)`);
  return path;
}

/**
 * The reverse commands' configuration (src/reverse/service.ts): argv first,
 * under the same refusals as parseConfig, then the reverse mirror's own
 * targets under the same rules, and for reverse-run and reverse-clear-halt
 * the echo key's path. reverse-init reads SYNC_BRIDGE_REVERSE_PG_URL only.
 */
export function parseReverseConfig(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): ReverseConfig {
  guardArgv(argv, [REVERSE_MONGO_ENV, REVERSE_PG_ENV]);
  const [command, ...rest] = argv;
  if (!isReverseCommand(command)) throw new ConfigError("USAGE", USAGE_TEXT);
  const values = readFlags(command, rest);
  const clearHalt = command === "reverse-clear-halt" ? parseClearHalt(values, command) : null;
  const init = command === "reverse-init";
  const mongo = init ? null : parseMongoUri(env[REVERSE_MONGO_ENV], REVERSE_MONGO_ENV);
  const pg = parsePgUrl(env, REVERSE_PG_ENV);
  const echoKeyFile = init ? null : parseEchoKeyFile(env);
  const config = { command, clearHalt, mongo, pg } as ReverseConfig;
  return Object.freeze(Object.defineProperty(config, "echoKeyFile", { value: echoKeyFile, enumerable: false }));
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
 * The fallback start of an archive whose oplog is empty (plan §6.1 and the D4
 * runbook section 5 step 3): the key's UTC stamp minus 10 minutes, whole
 * seconds, increment 0. T0 is the same timestamp. That skips nothing the
 * stream delivers, because every real oplog entry has an increment of at
 * least 1, and the backup host's clock is not cluster time, so the 10 minutes
 * are what cover the gap between the two. The key is never echoed.
 */
function fallbackStart(archiveKey: string): OplogTs {
  let stampMs: number;
  try {
    stampMs = archiveStampFromKey(archiveKey);
  } catch {
    // ArchiveAgeError: its message is value-free, but the code here is the bridge's own.
    throw new ConfigError(
      "ARCHIVE_KEY_INVALID",
      "--archive-key is not an exact final backup key, mongo/<label>-<YYYY-MM-DDTHHMMSSZ>.archive.gz, with a real UTC time (value not echoed)",
    );
  }
  const t = Math.floor(stampMs / 1000) - FALLBACK_LEAD_SECONDS;
  if (!isUint32(t)) {
    throw new ConfigError("ARCHIVE_KEY_INVALID", "--archive-key names a time the fallback start cannot be derived from (value not echoed)");
  }
  return { t, i: 0 };
}

/**
 * The stream bounds from an archive-meta/v1 file (packages/data-model
 * bin/archive-meta.ts), plan §6.1:
 *
 * - oplog bounds present: the start is oplog.first_ts (inclusive) and T0 is
 *   oplog.last_ts. A key is refused here (ARCHIVE_KEY_UNEXPECTED), so it
 *   cannot be mistaken for a second source of the start.
 * - both bounds null (no writes during the dump): the start and T0 are the
 *   archive key's time minus 10 minutes, and the key is required
 *   (ARCHIVE_OPLOG_EMPTY without one).
 *
 * Half-null bounds, or null bounds with a non-zero entry count, are not what
 * the producer writes, so they are ARCHIVE_META_INVALID.
 */
export function parseArchiveMeta(json: string, archiveKey: string | null = null): ArchiveBounds {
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
  if (oplog.first_ts === null && oplog.last_ts === null) {
    if (oplog.entries !== undefined && oplog.entries !== 0) {
      throw new ConfigError("ARCHIVE_META_INVALID", "archive-meta oplog bounds are null but oplog.entries is not 0");
    }
    if (archiveKey === null) {
      throw new ConfigError(
        "ARCHIVE_OPLOG_EMPTY",
        "the archive's oplog is empty (null bounds); pass the archive's final object key with --archive-key to start at its time minus 10 minutes (plan §6.1)",
      );
    }
    const start = fallbackStart(archiveKey);
    return { startAt: start, t0: start, mode: "empty-oplog-fallback" };
  }
  if (oplog.first_ts === null || oplog.last_ts === null) {
    throw new ConfigError("ARCHIVE_META_INVALID", "archive-meta oplog.first_ts and oplog.last_ts must both be null or both be timestamps");
  }
  const startAt = readTs(oplog.first_ts, "first_ts");
  const t0 = readTs(oplog.last_ts, "last_ts");
  if (compareTs(startAt, t0) > 0) {
    throw new ConfigError("ARCHIVE_META_INVALID", "archive-meta oplog.first_ts is after oplog.last_ts");
  }
  if (archiveKey !== null) {
    throw new ConfigError(
      "ARCHIVE_KEY_UNEXPECTED",
      "--archive-key is only for an archive whose oplog is empty; this archive's oplog bounds set the start (value not echoed)",
    );
  }
  return { startAt, t0, mode: "archive-oplog" };
}
