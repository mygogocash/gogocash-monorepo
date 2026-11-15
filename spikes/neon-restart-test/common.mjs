/**
 * Shared pieces of the restart test (#6342): the project guard, the
 * statistics, error labels, and where the run files go.
 *
 * Nothing here prints a connection string or an API key. Every output line of
 * the three scripts is a label and numbers; an error is printed as a label
 * only, because a driver message can quote a host or a user name.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The real project. No script in this folder may act on it (#6338 rules). */
export const GOGOCASH_PROJECT_ID = "quiet-wind-76450848";

const PROJECT_ID_PATTERN = /^[a-z0-9-]{1,60}$/;

/**
 * Refuses the `gogocash` project and anything that is not a well-formed
 * project id. The check runs before any connection or API call.
 */
export function projectGuard(projectId) {
  if (typeof projectId !== "string" || !PROJECT_ID_PATTERN.test(projectId)) {
    return {
      ok: false,
      reason: "refused: NEON_PROJECT_ID is not a project id",
    };
  }
  if (projectId === GOGOCASH_PROJECT_ID) {
    return { ok: false, reason: "refused: this is the gogocash project" };
  }
  return { ok: true, reason: null };
}

/**
 * True when the connection string's host is a Neon host (`*.neon.tech`).
 * Returns a boolean only; nothing of the string is kept or printed.
 */
export function isNeonHost(connectionString) {
  if (typeof connectionString !== "string") return false;
  try {
    const host = new URL(connectionString).hostname.toLowerCase();
    return host.endsWith(".neon.tech");
  } catch {
    return false;
  }
}

/**
 * The same guard on the server side: Neon sets `neon.project_id` on its
 * computes, so a connection string that points into the `gogocash` project is
 * refused even when NEON_PROJECT_ID was set to the spike's id. A server that
 * does not set it passes only when the host is not a Neon host (a local
 * Postgres); a Neon host that does not say which project it is in is refused.
 */
export async function serverProjectGuard(
  client,
  expectedProjectId,
  { neonHost = false } = {},
) {
  const { rows } = await client.query(
    "SELECT current_setting('neon.project_id', true) AS project_id",
  );
  const actual = rows[0]?.project_id ?? null;
  if (actual === null || actual === "") {
    if (neonHost) {
      return {
        ok: false,
        reason: "refused: a Neon host that does not report neon.project_id",
        server: "neon_unknown",
      };
    }
    return { ok: true, reason: null, server: "not_neon" };
  }
  if (actual === GOGOCASH_PROJECT_ID) {
    return {
      ok: false,
      reason: "refused: the database belongs to the gogocash project",
    };
  }
  if (actual !== expectedProjectId) {
    return {
      ok: false,
      reason: "refused: the database is not in NEON_PROJECT_ID",
    };
  }
  return { ok: true, reason: null, server: "neon_spike" };
}

/** Nearest-rank percentile; null for no values; the input is not reordered. */
export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(1, Math.ceil((p / 100) * sorted.length)) - 1];
}

const round = (v) => (v === null ? null : Math.round(v * 1000) / 1000);

export function summarize(samples) {
  return {
    count: samples.length,
    p50_ms: round(percentile(samples, 50)),
    p95_ms: round(percentile(samples, 95)),
    max_ms: round(
      samples.length ? samples.reduce((a, b) => Math.max(a, b)) : null,
    ),
  };
}

const KNOWN_MESSAGES = [
  [/^Connection terminated/, "connection_terminated"],
  [/^Query read timeout/, "query_timeout"],
  [/timeout expired/i, "connect_timeout"],
  [
    /encountered a connection error and is not queryable/,
    "client_not_queryable",
  ],
  [/closed and is not queryable/, "client_closed"],
];

/**
 * An error as a label: a SQLSTATE or a system code when there is one, a fixed
 * label for a known driver message, else the error's class name. Never the
 * message itself.
 */
export function errorLabel(error) {
  if (!error || typeof error !== "object") return "error";
  if (
    typeof error.code === "string" &&
    /^[A-Za-z0-9_]{1,40}$/.test(error.code)
  ) {
    return error.code;
  }
  const message = typeof error.message === "string" ? error.message : "";
  for (const [pattern, label] of KNOWN_MESSAGES)
    if (pattern.test(message)) return label;
  return typeof error.name === "string" && /^[A-Za-z]{1,40}$/.test(error.name)
    ? error.name
    : "error";
}

export const print = (line) => console.log(JSON.stringify(line));

/** Reads `--label <name>`; the label names the run files under out/. */
export function readLabel(argv) {
  const i = argv.indexOf("--label");
  const label = i >= 0 ? argv[i + 1] : undefined;
  return typeof label === "string" && /^[a-z0-9-]{1,40}$/.test(label)
    ? label
    : null;
}

/** Missing variables, by name only. */
export function missingVariables(names, env = process.env) {
  return names.filter((name) => !env[name]);
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** out/ is ignored by the root .gitignore (`out/`). */
export const OUT_DIR = path.join(here, "out");

export const outFile = (label, suffix) =>
  path.join(OUT_DIR, `${label}-${suffix}`);

/**
 * Client settings shared by the writer and the checker. TLS and the password
 * come from the connection string; channel binding is used when offered.
 */
export function clientConfig(connectionString, env = process.env) {
  const connectMs = Number(env.RESTART_TEST_CONNECT_TIMEOUT_MS) || 15_000;
  return {
    connectionString,
    enableChannelBinding: true,
    connectionTimeoutMillis: connectMs,
    query_timeout: 15_000,
    keepAlive: true,
  };
}

/** Common start of every script: variables, guard, label. Returns an exit code or null. */
export function preflight(names, argv, env = process.env) {
  const missing = missingVariables(names, env);
  if (missing.length > 0) {
    console.error(`missing: ${missing.join(", ")}`);
    return 2;
  }
  const guard = projectGuard(env.NEON_PROJECT_ID);
  if (!guard.ok) {
    console.error(guard.reason);
    return 2;
  }
  if (readLabel(argv) === null) {
    console.error(
      "usage: --label <name> (lower-case letters, digits and dashes)",
    );
    return 2;
  }
  return null;
}
