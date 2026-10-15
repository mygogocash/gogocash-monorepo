// The W1 S5 Hyperdrive specs and the offline verifier (design 2.6). Each preview
// API Worker gets one Hyperdrive config: its own role, the direct origin on port
// 5432, caching disabled and verify-full. The verifier parses the JSON that
// `wrangler hyperdrive get` prints after its banner, and it makes no network call.
// Its findings name a field or a rule and never a value.
import { fingerprintOf, PREVIEW_TARGET } from "./credential.mjs";

/** Exactly two configs. W1 has no cached config: both reads are read-after-write. */
export const HYPERDRIVE_SPECS = Object.freeze([
  Object.freeze({
    name: "gogocash-customer-api-preview",
    binding: "HYPERDRIVE",
    role: "customer_rw",
    connectionUser: `customer_rw.${PREVIEW_TARGET.branchSuffix}`,
    target: PREVIEW_TARGET,
    port: 5432,
    caching: "disabled",
    sslmode: "verify-full",
    why: "auth is read before sign-in, and admin saves are read back at once (customer-api README:40,46)",
  }),
  Object.freeze({
    name: "gogocash-admin-api-preview",
    binding: "HYPERDRIVE",
    role: "admin_rw",
    connectionUser: `admin_rw.${PREVIEW_TARGET.branchSuffix}`,
    target: PREVIEW_TARGET,
    port: 5432,
    caching: "disabled",
    sslmode: "verify-full",
    why: "the session snapshot and every admin read are read-after-write (admin-api README:70,114)",
  }),
]);

const SECRET_KEYS = new Set(["password", "access_client_secret", "client_secret"]);

/** Unparseable input. The message is the code, so nothing from the input is echoed. */
export class HyperdriveError extends Error {
  constructor(code) {
    super(code);
    this.name = "HyperdriveError";
    this.code = code;
  }
}

function configJson(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new HyperdriveError("JSON");
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new HyperdriveError("JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new HyperdriveError("JSON");
  return parsed;
}

/** Whether a credential-bearing key appears anywhere in `value`. Only the key is checked, never its value. */
function holdsSecretKey(value) {
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([key, inner]) => SECRET_KEYS.has(key) || holdsSecretKey(inner));
}

/**
 * Checks one config against its spec and the S5 target. PlanetScale's shared
 * host and physical database do not identify a branch: its connection user
 * must also match the suffix pinned in trusted source. Throws for non-JSON.
 */
export function verifyHyperdriveConfig(text, spec, expectTarget) {
  const config = configJson(text);
  const origin = config.origin !== null && typeof config.origin === "object" ? config.origin : {};
  const mtls = config.mtls !== null && typeof config.mtls === "object" ? config.mtls : {};
  const findings = [];

  if (config.name !== spec.name) findings.push("name is not the spec name");
  if (typeof config.id !== "string" || !/^[0-9a-f]{32}$/.test(config.id)) {
    findings.push("id is not 32 hex characters");
  }
  const expectedUser = spec.connectionUser ?? spec.role;
  if (origin.user !== expectedUser) {
    findings.push(
      typeof origin.user === "string" && (origin.user === "postgres" || origin.user.startsWith("postgres."))
        ? "user is postgres: an integration-created config; never bind it (runbook §6)"
        : `user is not ${spec.role}`,
    );
  }
  if (origin.port !== spec.port) findings.push(`port is not ${spec.port}`);
  if (origin.scheme !== "postgres" && origin.scheme !== "postgresql") {
    findings.push("scheme is not postgres or postgresql");
  }
  const host = typeof origin.host === "string" ? origin.host.toLowerCase() : "";
  if (spec.target && (host !== spec.target.host || origin.port !== spec.target.port || origin.database !== spec.target.database)) {
    findings.push("origin is not the approved preview origin");
  }
  if (host === "") {
    findings.push("origin host is absent");
  } else if (host.endsWith(".hyperdrive.local") || host.includes("pooler")) {
    findings.push("origin host is a pooler endpoint");
  }
  const fingerprint = host === "" ? null : fingerprintOf({ host, port: origin.port, database: origin.database });
  if (fingerprint !== expectTarget) findings.push("origin is not the S5 target");

  const caching = config.caching;
  if (caching === undefined || caching === null || typeof caching !== "object") {
    findings.push("caching is absent");
  } else {
    if (caching.disabled !== true) findings.push("caching is not disabled");
    if (caching.max_age !== undefined || caching.stale_while_revalidate !== undefined) {
      findings.push("caching has a max_age or stale_while_revalidate");
    }
  }
  if (mtls.sslmode !== spec.sslmode) findings.push(`mtls.sslmode is not ${spec.sslmode}`);
  if (holdsSecretKey(config)) findings.push("a credential field is present; treat it as exposed");

  return { ok: findings.length === 0, findings, config };
}
