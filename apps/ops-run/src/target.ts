/**
 * The target database: parsed from OPS_RUN_MONGO_URI and nothing else.
 *
 * The URI comes from the environment, never argv, so it stays out of shell
 * history and the process list. It must name a database explicitly: the
 * driver's silent default (`test`) is a real database name on preview, so
 * "no database" must be an error, not a guess. What ops-run prints and
 * digests is the fingerprint `<sorted hosts>/<db>`, following the
 * `--confirm-target=<hosts>/<db>` precedent in
 * apps/api/scripts/cleanup-blank-unique-contacts.ts: no credentials, no
 * query options, no scheme.
 */
import { MongoClient, type Db } from "mongodb";

import type { DatabaseName, OpsConnection } from "./types.ts";

export interface Target {
  /** Lower-cased, de-duplicated and sorted. */
  readonly hosts: readonly string[];
  readonly database: string;
  /** `<sorted hosts>/<db>`: the only form of the target ops-run ever prints. */
  readonly fingerprint: string;
  /** Non-enumerable, so JSON.stringify and util.inspect of a Target never show it. */
  readonly uri: string;
}

export class TargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TargetError";
  }
}

const URI_SHAPE = /^(mongodb(?:\+srv)?):\/\/([^/?]+)(\/[^?]*)?(\?.*)?$/i;
const HOST = /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;
/** Stricter than MongoDB itself, so the name is always safe to print. */
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
/** Server databases a Gate-2 step must never treat as the application target. */
const SERVER_DATABASES = new Set(["admin", "local", "config"]);
const APP_NAME_MAX_BYTES = 128;

export function parseTarget(uri: string | undefined): Target {
  const trimmed = uri?.trim() ?? "";
  if (trimmed === "") throw new TargetError("OPS_RUN_MONGO_URI is not set");
  const match = URI_SHAPE.exec(trimmed);
  if (match === null) {
    throw new TargetError("OPS_RUN_MONGO_URI is not a mongodb:// or mongodb+srv:// connection string (value not echoed)");
  }

  // Everything before the last `@` is credentials and is never kept.
  const authority = match[2]!;
  const hosts = authority
    .slice(authority.lastIndexOf("@") + 1)
    .toLowerCase()
    .split(",");
  if (hosts.some((host) => !HOST.test(host))) {
    throw new TargetError("OPS_RUN_MONGO_URI has a host list ops-run cannot read (value not echoed)");
  }

  let database: string;
  try {
    database = decodeURIComponent((match[3] ?? "").slice(1));
  } catch {
    throw new TargetError("OPS_RUN_MONGO_URI has a database name that is not valid percent-encoding");
  }
  if (database === "") {
    throw new TargetError("OPS_RUN_MONGO_URI names no database; ops-run needs an explicit /<database> in the path");
  }
  if (!DATABASE_NAME.test(database)) {
    throw new TargetError("OPS_RUN_MONGO_URI names a database ops-run does not accept (letters, digits, '_' and '-' only)");
  }
  if (SERVER_DATABASES.has(database)) {
    throw new TargetError(`OPS_RUN_MONGO_URI names the server database ${database}; name the application database instead`);
  }

  const sorted = [...new Set(hosts)].sort();
  const target: Omit<Target, "uri"> = { hosts: sorted, database, fingerprint: `${sorted.join(",")}/${database}` };
  return Object.defineProperty(target, "uri", { value: trimmed, enumerable: false }) as Target;
}

/**
 * `ops-run/<step>/<operator>`, so the server log and the G0-b census
 * attribute every connection to a step and a person. A dry-run without
 * `--operator` uses `dry-run` in the operator slot.
 */
export function appNameFor(stepId: string, operator: string | null): string {
  const appName = `ops-run/${stepId}/${operator ?? "dry-run"}`;
  if (Buffer.byteLength(appName, "utf8") > APP_NAME_MAX_BYTES) {
    throw new TargetError(`appName exceeds MongoDB's ${APP_NAME_MAX_BYTES}-byte limit`);
  }
  return appName;
}

/** The real connector. Wired only in bin/ops-run.ts; tests inject a fake. */
export async function connectMongo(target: Target, appName: string): Promise<OpsConnection> {
  const client = new MongoClient(target.uri, { appName, serverSelectionTimeoutMS: 15_000 });
  try {
    await client.connect();
  } catch (error) {
    // The connect error is the one worth reporting; a failed close of a
    // client that never connected adds nothing to it.
    await client.close().catch(() => undefined);
    throw error;
  }
  // An explicit map, so a database name never falls through to the target:
  // `local` and `config` carry only the guard's fixed oplog-window reads.
  const databases: Record<DatabaseName, Db> = {
    target: client.db(target.database),
    admin: client.db("admin"),
    local: client.db("local"),
    config: client.db("config"),
  };
  return {
    command: (database, doc) => databases[database].command(doc),
    close: () => client.close(),
  };
}
