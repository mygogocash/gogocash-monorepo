/**
 * The production loader port (#3022): rows reach Postgres through
 * `psql \copy ... FROM pstdin`, and DDL, the post-load constraint builds and
 * the checks go through one pg 8.23.1 client (decision 17). COPY goes through
 * psql so the loader needs no pg-copy-streams.
 *
 * The connection comes from the libpq PG* environment only, never from argv:
 * psql gets an environment of PATH plus the PG* variables below, and its
 * argv carries no host, user, password or connection string, so none of them
 * reaches the process list or a log. A TCP host must use
 * PGSSLMODE=verify-full; only an absolute socket directory may go without TLS.
 *
 * Errors are value-free: a failure surfaces as a PortError with a code and,
 * when Postgres reported one, the SQLSTATE. psql runs with
 * VERBOSITY=sqlstate and SHOW_CONTEXT=never, its stderr is captured and
 * reduced to the SQLSTATE, and it is never echoed; a driver error is never
 * chained, because its message and detail can quote a row.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";

import pg from "pg";

import { PortError, quoteIdent, type LoaderPort, type QualifiedTable } from "./types.ts";

/** The part of a pg Client this port uses; tests inject a stub. */
export interface ClientLike {
  connect(): Promise<unknown>;
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<unknown>;
}

interface PsqlPortOptions {
  /** The psql binary, or a wrapper with psql's interface. Default: `psql` on PATH. */
  psql?: string;
  /** The environment to read PATH and PG* from. Default: process.env. */
  env?: NodeJS.ProcessEnv;
  client?: ClientLike;
}

/**
 * The libpq variables psql may see. PGSERVICE and PGSERVICEFILE are left
 * out: a service file overrides the environment in libpq, so it could send
 * psql somewhere the pg client and assertConnectionEnv never looked.
 * PGHOSTADDR is refused for the same reason: libpq connects to it over TCP
 * while the pg client ignores it.
 */
const PSQL_ENV = [
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
  "PGPASSFILE",
  "PGSSLMODE",
  "PGSSLROOTCERT",
  "PGSSLCERT",
  "PGSSLKEY",
  "PGSSLCRL",
  "PGSSLCRLDIR",
  "PGSSLSNI",
  "PGAPPNAME",
  "PGCONNECT_TIMEOUT",
  "PGOPTIONS",
] as const;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const PSQL_SQLSTATE = /\b(?:ERROR|FATAL|PANIC):\s+([0-9A-Z]{5})\b/;
const STDERR_LIMIT = 64 * 1024;

const isSocketDir = (host: string): boolean => host.startsWith("/");

/**
 * Dress-only loopback: pg18-proof connects etl_loader to 127.0.0.1 without
 * TLS. Production TCP still needs verify-full. The flag is ignored when
 * PGSSLMODE is verify-full, and it never matches a non-loopback host.
 */
const isLoopbackPlain = (env: NodeJS.ProcessEnv, host: string): boolean =>
  env.MIGRATION_LOADER_LOOPBACK_PLAIN === "1" &&
  env.PGSSLMODE !== "verify-full" &&
  (host === "127.0.0.1" || host === "::1");

/**
 * Refuses an environment psql and the pg client must not connect with:
 * PGHOST, PGDATABASE and PGUSER are required, PGHOST names one host,
 * PGHOSTADDR is unset, a TCP host needs PGSSLMODE=verify-full and PGPORT is
 * a port number unless MIGRATION_LOADER_LOOPBACK_PLAIN=1 on 127.0.0.1/::1.
 * An IP PGHOST using TLS also needs PGSSLSERVERNAME as a single DNS name:
 * Node 26 forbids TLS SNI of an IP, and verify-full still has to check a
 * name on the certificate. The error carries the code only, never a value.
 */
export function assertConnectionEnv(env: NodeJS.ProcessEnv): void {
  const refuse = (): never => {
    throw new PortError("connection-env", null);
  };
  if ((["PGHOST", "PGDATABASE", "PGUSER"] as const).some((name) => !env[name]?.trim())) refuse();
  const host = env.PGHOST!.trim();
  if (host.includes(",")) refuse();
  if (env.PGHOSTADDR?.trim()) refuse();
  if (!isSocketDir(host) && env.PGSSLMODE !== "verify-full" && !isLoopbackPlain(env, host)) refuse();
  if (!isSocketDir(host) && !isLoopbackPlain(env, host) && isIP(host) !== 0) {
    const sni = env.PGSSLSERVERNAME?.trim() ?? "";
    if (sni === "" || isIP(sni) !== 0 || sni.includes(",")) refuse();
  }
  if (env.PGPORT !== undefined && env.PGPORT !== "") {
    const port = Number(env.PGPORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) refuse();
  }
}

/** Every column comes back as its Postgres text, or null: the port's contract. */
const rawText = (value: string): string => value;
const RAW_TYPES = { getTypeParser: (_oid: number, _format?: string) => rawText };

interface ClientConfig {
  host: string;
  port: number | undefined;
  database: string;
  user: string;
  /** Non-enumerable, so JSON.stringify and inspect never show it. */
  password?: string;
  ssl: false | { rejectUnauthorized: true; ca?: string; servername?: string };
  application_name: string;
  types: typeof RAW_TYPES;
}

/**
 * The pg client configuration for an environment that passed
 * assertConnectionEnv: TLS verified against PGSSLROOTCERT (or the system
 * roots when it is unset or `system`, as in libpq) on TCP, none on a socket.
 * Node 26 forbids TLS SNI of an IP. A DNS PGHOST still sends that host as
 * `servername`. An IP PGHOST (asserted above) uses PGSSLSERVERNAME so the
 * Client upgrades the TCP socket with a DNS SNI/verify name. pg itself
 * would omit `servername` for an IP; we cannot, because verify-full must
 * still match a name on the certificate.
 */
export function clientConfig(env: NodeJS.ProcessEnv): ClientConfig {
  const host = env.PGHOST!.trim();
  const config: ClientConfig = {
    host,
    port: env.PGPORT ? Number(env.PGPORT) : undefined,
    database: env.PGDATABASE!,
    user: env.PGUSER!,
    ssl:
      isSocketDir(host) || isLoopbackPlain(env, host)
        ? false
        : {
            rejectUnauthorized: true,
            servername: isIP(host) === 0 ? host : env.PGSSLSERVERNAME!.trim(),
            ...rootCertificate(env.PGSSLROOTCERT),
          },
    application_name: "migration-loader",
    types: RAW_TYPES,
  };
  if (env.PGPASSWORD !== undefined) {
    Object.defineProperty(config, "password", { value: env.PGPASSWORD, enumerable: false });
  }
  return config;
}

function rootCertificate(path: string | undefined): { ca?: string } {
  if (!path || path === "system") return {};
  try {
    return { ca: readFileSync(path, "utf8") };
  } catch {
    throw new PortError("connection-env", null);
  }
}

/** The SQLSTATE of a driver error, if it carries one; nothing else of it. */
function sqlstateOf(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && SQLSTATE.test(code) ? code : null;
}

/** A quoted identifier for the \copy line, which a control character would break. */
function copyIdent(name: string): string {
  if (name === "" || /[\u0000-\u001f]/.test(name)) throw new PortError("copy-failed", null);
  return quoteIdent(name);
}

/** PATH plus the libpq variables, and UTF8 as the COPY client encoding. */
function psqlEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  if (env.PATH !== undefined) out.PATH = env.PATH;
  for (const name of PSQL_ENV) {
    if (env[name] !== undefined) out[name] = env[name];
  }
  out.PGCLIENTENCODING = "UTF8";
  return out;
}

export async function psqlPort(options: PsqlPortOptions): Promise<LoaderPort> {
  const env = options.env ?? process.env;
  assertConnectionEnv(env);
  const psql = options.psql ?? "psql";
  const childEnv = psqlEnv(env);
  const client: ClientLike = options.client ?? new pg.Client(clientConfig(env) as pg.ClientConfig);
  try {
    await client.connect();
  } catch (error) {
    throw new PortError("connection-env", sqlstateOf(error));
  }
  let closed = false;

  async function copyIn(table: QualifiedTable, columns: readonly string[], lines: AsyncIterable<string>): Promise<number> {
    if (columns.length === 0) throw new PortError("copy-failed", null);
    const command =
      `\\copy ${copyIdent(table.schema)}.${copyIdent(table.table)} ` +
      `(${columns.map(copyIdent).join(", ")}) FROM pstdin WITH (FORMAT text)`;
    const child = spawn(
      psql,
      ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=sqlstate", "-v", "SHOW_CONTEXT=never", "-c", command],
      { env: childEnv, stdio: ["pipe", "ignore", "pipe"] },
    );
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < STDERR_LIMIT) stderr += chunk;
    });
    const exited = new Promise<{ code: number | null; started: boolean }>((resolve) => {
      child.once("error", () => resolve({ code: null, started: false }));
      child.once("close", (code) => resolve({ code, started: true }));
    });
    let gone = false;
    void exited.then(() => {
      gone = true;
    });
    // EPIPE once psql has exited; the exit status reports why.
    let broken = false;
    child.stdin.on("error", () => {
      broken = true;
    });

    let sent = 0;
    let unsent = false;
    let failure: unknown;
    try {
      for await (const line of lines) {
        if (gone || broken) {
          unsent = true;
          break;
        }
        // A raw line break splits a row, and a line that is exactly \. ends
        // COPY text input early, committing the lines before it. An encoded
        // cell never produces either.
        if (line.includes("\n") || line.includes("\r") || line === "\\.") {
          throw new PortError("copy-failed", null);
        }
        if (!child.stdin.write(`${line}\n`)) {
          await Promise.race([once(child.stdin, "drain").catch(() => undefined), exited]);
        }
        sent += 1;
      }
    } catch (error) {
      failure = error;
      // Ending stdin would commit the lines sent so far. A line with one
      // field too many makes the COPY fail instead, so nothing is loaded;
      // this also holds behind a wrapper (docker exec) that a signal would
      // not reach.
      if (!gone && !broken) child.stdin.write(`${"\t".repeat(columns.length)}\n`);
    } finally {
      child.stdin.end();
    }
    const { code, started } = await exited;
    if (failure !== undefined) throw failure;
    if (!started) throw new PortError("copy-failed", null);
    if (code !== 0) throw new PortError("copy-failed", PSQL_SQLSTATE.exec(stderr)?.[1] ?? null);
    // psql exited 0 before it read every line: refuse rather than report a
    // partial load as whole.
    if (broken || unsent) throw new PortError("copy-failed", null);
    return sent;
  }

  return {
    kind: "psql",
    async exec(sql) {
      try {
        await client.query(sql);
      } catch (error) {
        throw new PortError("exec-failed", sqlstateOf(error));
      }
    },
    async query(sql, params) {
      try {
        const result = await client.query(sql, params === undefined ? undefined : [...params]);
        return result.rows as Record<string, string | null>[];
      } catch (error) {
        throw new PortError("query-failed", sqlstateOf(error));
      }
    },
    copyIn,
    async close() {
      if (closed) return;
      closed = true;
      await client.end();
    },
  };
}
