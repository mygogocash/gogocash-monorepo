// The startup guard on the Postgres connection string (#3024, G3: every
// client asserts sslmode=verify-full). parsePgUrl in
// apps/sync-bridge/src/config.ts applies the same rules (a deliberate copy,
// pinned by apps/sync-bridge/test/pg-url-copy.test.ts) plus its own single-host
// and explicit-database rules. The URL must be postgres://
// or postgresql:// without a fragment, carry only the TLS query parameters,
// none of them twice, and set sslmode to exactly verify-full, so the driver
// verifies both the server certificate and the host name.
//
// The guard is stricter than node-postgres so that the two never read the
// same string differently:
// - pg-connection-string 2.14.0 runs encodeURI over a string that holds a
//   space or a malformed percent escape, then restores only digit-digit
//   escapes. On that path an encoded name such as ssl%6Dode stays literal,
//   the driver finds no sslmode and connects without TLS. A URL with a space,
//   a control character (the URL parser silently drops tabs and newlines) or
//   a malformed percent escape is therefore refused.
// - Parameter names, and the sslmode value, are compared exactly as written:
//   a percent- or plus-encoded name is not an allowed name, and an encoded
//   verify-full is not verify-full.
// - That library keeps the last of a repeated parameter, so a repeat is
//   refused rather than read.
// - sslrootcert, sslcert and sslkey are read with fs.readFileSync relative to
//   the working directory. Only an absolute path is accepted; libpq's
//   sslrootcert=system has no meaning to node-postgres.
// - With sslmode=verify-full node-postgres passes no rejectUnauthorized to
//   tls.connect, so NODE_TLS_REJECT_UNAUTHORIZED=0 in the environment would
//   turn certificate checks off for the whole process. It is refused too.
//
// The guard runs only on the CLI path (src/main.ts). The real-Postgres tier
// (test:pg) reads COMPARE_TEST_PG_URL in test/pg/harness.ts and passes it
// straight to connectPg, the same split as sync-bridge (src/config.ts against
// test/pg/applier.pg.test.ts and createPgSqlClient). The plaintext local tier
// therefore needs no escape, and no setting, test or production, skips this
// check.
//
// This file is pure: it never imports the driver or opens a connection. Every
// message names the variable and the rule only, never the URL, the user, the
// password, the host or a parameter value.

import { isAbsolute } from "node:path";

export type PgUrlErrorCode = "PG_URL_MISSING" | "PG_URL_INVALID" | "PG_URL_SSLMODE" | "PG_TLS_VERIFY_DISABLED";

export class PgUrlError extends Error {
  readonly code: PgUrlErrorCode;

  constructor(code: PgUrlErrorCode, message: string) {
    super(message);
    this.name = "PgUrlError";
    this.code = code;
  }
}

const PG_SHAPE = /^(postgres(?:ql)?):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?$/i;

/**
 * Query parameters the CLI accepts on the Postgres URL. node-postgres also
 * reads host, port, user, password, database, options and ssl from the query
 * string, where they would override the URL or its TLS settings.
 */
const PG_PARAMETERS = new Set(["sslmode", "sslrootcert", "sslcert", "sslkey", "sslnegotiation"]);

/** The parameters node-postgres reads as file paths. */
const FILE_PARAMETERS = new Set(["sslrootcert", "sslcert", "sslkey"]);

/** A space or an ASCII control character anywhere in the URL. */
const SPACE_OR_CONTROL = /[\u0000-\u0020\u007f]/;

/**
 * pg-connection-string 2.14.0 re-encodes a string that matches
 * / |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i. This is that pattern without the space
 * (refused above), plus a percent sign one or two characters from the end.
 */
const MALFORMED_ESCAPE = /%[^a-f0-9]|%[a-f0-9][^a-f0-9]|%[a-f0-9]?$/i;

/** The TLS-wide switch Node reads in tls.connect when no option overrides it. */
const NODE_TLS_SWITCH = "NODE_TLS_REJECT_UNAUTHORIZED";

/**
 * The trimmed value of `env[name]` when it is a Postgres URL that sets
 * sslmode=verify-full; otherwise a PgUrlError that names `name` and the rule.
 */
export function verifiedPgUrlFromEnv(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const url = env[name]?.trim() ?? "";
  if (url === "") throw new PgUrlError("PG_URL_MISSING", `${name} is not set`);
  const match = PG_SHAPE.exec(url);
  if (match === null) {
    throw new PgUrlError(
      "PG_URL_INVALID",
      `${name} is not a postgres:// or postgresql:// connection string without a fragment (value not echoed)`,
    );
  }
  if (SPACE_OR_CONTROL.test(url) || MALFORMED_ESCAPE.test(url)) {
    throw new PgUrlError(
      "PG_URL_INVALID",
      `${name} has a space, a control character or a malformed percent escape; percent-encode it (value not echoed)`,
    );
  }
  // Split as written: a name is never decoded, so it cannot differ from the
  // name the driver reads. Empty pairs are skipped, as URLSearchParams does.
  const pairs = new Map<string, string>();
  for (const pair of (match[4] ?? "").slice(1).split("&")) {
    if (pair === "") continue;
    const equals = pair.indexOf("=");
    const parameter = equals === -1 ? pair : pair.slice(0, equals);
    const rawValue = equals === -1 ? "" : pair.slice(equals + 1);
    if (!PG_PARAMETERS.has(parameter)) {
      throw new PgUrlError(
        "PG_URL_INVALID",
        `${name} has a query parameter the CLI does not accept (only ${[...PG_PARAMETERS].join(", ")}, written unencoded; value not echoed)`,
      );
    }
    // The name is one of the allowed five, so it is safe to print.
    if (pairs.has(parameter)) throw new PgUrlError("PG_URL_INVALID", `${name} repeats the ${parameter} parameter`);
    pairs.set(parameter, rawValue);
  }
  if (pairs.get("sslmode") !== "verify-full") {
    throw new PgUrlError(
      "PG_URL_SSLMODE",
      `${name} must set sslmode=verify-full, so the server certificate and host name are verified`,
    );
  }
  for (const [parameter, rawValue] of pairs) {
    if (!FILE_PARAMETERS.has(parameter)) continue;
    // Decoded the way the driver decodes a value: no malformed escape and no
    // space reach this point, so both read the same path.
    const path = new URLSearchParams(`v=${rawValue}`).get("v") ?? "";
    if (!isAbsolute(path)) {
      throw new PgUrlError(
        "PG_URL_INVALID",
        `${name} sets ${parameter} to a path that is not absolute; node-postgres opens it relative to the working directory, and sslrootcert=system works only with libpq (value not echoed)`,
      );
    }
  }
  if (env[NODE_TLS_SWITCH] === "0") {
    throw new PgUrlError(
      "PG_TLS_VERIFY_DISABLED",
      `${NODE_TLS_SWITCH}=0 turns off certificate verification for every TLS connection in this process; unset it so ${name} is verified`,
    );
  }
  return url;
}
