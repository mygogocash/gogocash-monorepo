// The W1 S5 credential (design 2.4 and 3). The preview URL comes from the
// Keychain, or from one piped line with --conn-stdin. It is parsed by the rules
// below and reduced to a fingerprint. The fingerprint is the bridge's G16
// formula, so the same value identifies the same database in either tool.
//
// Nothing here prints a value. Errors carry a code, and a detail or hint that
// never includes the input. The pg client config keeps host and password
// non-enumerable, so JSON.stringify never serialises them.
import { createHash } from "node:crypto";

/** The Keychain item the agent reads. Its names are fixed by the W-3 entry (runbook §3). */
export const KEYCHAIN_DB = Object.freeze({
  service: "GoGoCash preview PlanetScale (agent)",
  account: "agent_preview",
});

/** Approved preview routing; the shared host/physical database alone are not branch identity. */
export const PREVIEW_TARGET = Object.freeze({
  host: "aws-ap-southeast-1-2.pg.psdb.cloud",
  port: 5432,
  database: "postgres",
  branchSuffix: "k660wozwfvzq",
});

const TARGET_PORT = 5432;
const SCHEME = /^postgres(?:ql)?:\/\//i;
const WHITESPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f]/;
const URL_PARTS = /^postgres(?:ql)?:\/\/([^/?#]*)\/([^?#]*)(?:\?([^#]*))?$/i;

/** A refusal or a precondition. `exitCode` is 2 for a refusal and 4 for a missing precondition. */
export class CredentialError extends Error {
  constructor(code, exitCode = 2, detail = "", hint = "") {
    super(code);
    this.name = "CredentialError";
    this.code = code;
    this.exitCode = exitCode;
    this.detail = detail;
    this.hint = hint;
  }
}

const shape = (detail) => new CredentialError("SHAPE", 2, detail);

function decodeOnce(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    throw shape("a percent escape is malformed");
  }
}

/** The G16 fingerprint: sha256 of `postgresql\n<host:port>\n<db>`, first 16 hex, over the normalised host. */
export function fingerprintOf({ host, port, database }) {
  const text = `postgresql\n${String(host).toLowerCase()}:${Number(port)}\n${database}`;
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/**
 * Parses one postgresql:// URL. Accepts exactly one host, port 5432 (or an
 * omitted port), a database, and sslmode=verify-full once. sslrootcert=system
 * is dropped. Production names and pooler endpoints are refused.
 */
export function parseConnectionString(text) {
  const input = String(text);
  if (!SCHEME.test(input)) {
    throw new CredentialError("SCHEME", 2, "", "store a postgresql:// URL (runbook §3)");
  }
  if (WHITESPACE_OR_CONTROL.test(input)) throw shape("a space or a control character");
  const parts = URL_PARTS.exec(input);
  if (parts === null) throw shape("not a URL with a path");
  const [, authority, databasePart, query = ""] = parts;

  const at = authority.indexOf("@");
  if (at < 0) throw shape("no credentials");
  const userinfo = authority.slice(0, at);
  const hostport = authority.slice(at + 1);
  const colon = userinfo.indexOf(":");
  if (colon < 0) throw shape("no password");
  const user = decodeOnce(userinfo.slice(0, colon));
  const password = decodeOnce(userinfo.slice(colon + 1));
  if (user === "" || password === "") throw shape("empty user or password");

  if (hostport.includes(",") || hostport.startsWith("[")) throw new CredentialError("HOSTS");
  const portAt = hostport.lastIndexOf(":");
  const host = (portAt < 0 ? hostport : hostport.slice(0, portAt)).toLowerCase();
  const rawPort = portAt < 0 ? "" : hostport.slice(portAt + 1);
  if (host === "") throw new CredentialError("HOSTS");
  let port = TARGET_PORT;
  if (rawPort !== "") {
    if (!/^\d+$/.test(rawPort)) throw new CredentialError("PORT");
    port = Number(rawPort);
  }
  const pooler =
    port === 6432 ||
    host.endsWith(".hyperdrive.local") ||
    host.split(".").some((label) => label === "pooler" || label.endsWith("-pooler"));
  if (pooler) throw new CredentialError("POOLER");
  if (port !== TARGET_PORT) throw new CredentialError("PORT");

  const database = decodeOnce(databasePart);
  if (database === "" || database.includes("/")) throw new CredentialError("DATABASE");
  if (/prod/i.test(user) || /prod/i.test(host) || /prod/i.test(database)) {
    throw new CredentialError("PRODUCTION");
  }

  let sslmodeCount = 0;
  let sslmode = null;
  for (const part of query.split("&")) {
    if (part === "") continue;
    const equals = part.indexOf("=");
    const key = equals < 0 ? part : part.slice(0, equals);
    const value = equals < 0 ? "" : part.slice(equals + 1);
    if (key === "sslmode") {
      sslmodeCount += 1;
      sslmode = value;
    } else if (key === "sslrootcert" && value === "system") {
      // Dropped: the client's own CA store is used, and no path is ever read.
    } else {
      throw new CredentialError("PARAM");
    }
  }
  if (sslmodeCount !== 1 || sslmode !== "verify-full") throw new CredentialError("SSLMODE");

  const fingerprint = fingerprintOf({ host, port, database });
  const ssl = { rejectUnauthorized: true };
  Object.defineProperty(ssl, "servername", { value: host, enumerable: false });
  const clientConfig = { port, user, database, ssl, connectionTimeoutMillis: 15000 };
  Object.defineProperty(clientConfig, "host", { value: host, enumerable: false });
  Object.defineProperty(clientConfig, "password", { value: password, enumerable: false });
  return { user, port, database, fingerprint, clientConfig };
}

const stripOneNewline = (text) => (text.endsWith("\n") ? text.slice(0, -1) : text);

function oneLine(raw) {
  const text = stripOneNewline(String(raw));
  if (text === "" || text.includes("\n") || text.includes("\r")) {
    throw new CredentialError("SHAPE", 2, "expected exactly one line");
  }
  return text;
}

/**
 * The URL text. With connStdin it is one piped line, and a terminal is refused
 * because it would echo. Otherwise it is the Keychain item (KEYCHAIN_DB); a
 * missing item is a precondition (exit 4) that names the item and no value.
 */
export function readCredential({ connStdin = false, io, runners = {} }) {
  if (connStdin) {
    if (io.isTTY === true) throw new CredentialError("TTY", 2, "pipe it; a terminal echoes");
    return oneLine((io.stdin ?? (() => ""))());
  }
  try {
    return oneLine(runners.keychain(KEYCHAIN_DB));
  } catch (error) {
    if (error !== null && typeof error === "object" && error.code === "KEYCHAIN_NOT_FOUND") {
      throw new CredentialError(
        "NOT_FOUND",
        4,
        `Keychain item not found: ${KEYCHAIN_DB.service} / ${KEYCHAIN_DB.account}`,
      );
    }
    if (error !== null && typeof error === "object" && error.code === "KEYCHAIN_FAILED") {
      // The detail names the item only. The runner's own message is never used.
      throw new CredentialError("KEYCHAIN_FAILED", 4, `Keychain read failed for ${KEYCHAIN_DB.service} / ${KEYCHAIN_DB.account}`);
    }
    throw error;
  }
}

/**
 * Masks what a server message must never show. Only server text goes through
 * it. Child-process output is never printed.
 */
export function redact(text) {
  return String(text)
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<redacted-url>")
    .replace(/\bhost=\S+/gi, "host=<redacted>")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "<ip>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "<email>")
    .replace(/[A-Za-z0-9_-]{20,}/g, "<token>")
    .slice(0, 200);
}
