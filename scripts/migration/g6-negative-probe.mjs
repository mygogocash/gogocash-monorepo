#!/usr/bin/env node
/**
 * g6-negative-probe — proves a MongoDB principal cannot write outside its G6
 * role (#3015, plan §2.1 G6).
 *
 * WHY. G6 replaces the shared template credential with one principal per
 * consumer, each holding a least-privilege role generated from the writer map.
 * Reading the role definitions back shows what was granted, but not what the
 * server enforces. The G6 evidence is therefore a negative write probe per
 * principal: every write the role must not make is attempted, and each one has
 * to be refused with MongoDB's Unauthorized error, code 13.
 *
 * WHAT IT ATTEMPTS. From the role plan (`g6-roles/v1`, written by
 * scripts/migration/g6-roles.mjs) and one role name, `probeTargets` derives:
 *   - `update` on every collection in the plan where the role lacks update;
 *   - `delete` on every collection in the plan where the role lacks remove;
 *   - `insert` on the dedicated `g6_negative_probe` collection only.
 * Every attempt is a no-op even if the server allowed it: update and delete
 * match a freshly generated ObjectId that no document has, and update never
 * upserts. The only write that can land is a `{ g6_probe: true }` marker in
 * `g6_negative_probe`, which no application reads. Inserts are never attempted
 * on a real collection, so an over-privileged principal cannot add a document
 * to application data through this probe.
 *
 * WHAT IT PRINTS. The principal (`user@db` from connectionStatus, each part
 * through the census redaction rule in lib/safe-label.mjs, so a name shaped
 * like an email, a host or an address prints as "(redacted)"), one counts line
 * naming the role and the plan digest, and one `collection op outcome code` row
 * for every attempt that was not denied. Never the URI, a host, a password or a
 * server error message: the connection string comes only from the environment,
 * and errors are reduced to their numeric code.
 *
 * THE PLAN IT PROBES. The plan's digest is recomputed and must match, so a
 * stale or hand-edited plan (one that adds a writer, say, and so drops that
 * collection's probe targets) is refused, and the counts line ties the verdict
 * to the digest the founder recorded.
 *
 * USAGE.
 *   G6_PROBE_URI=<set through a hidden prompt> \
 *     node scripts/migration/g6-negative-probe.mjs --plan <plan.json> --role <name>
 *
 * Runbook: docs/migration/g6-identities.md. Exit 0 PASS (every attempt denied),
 * 1 FAIL (a write was allowed) or INCONCLUSIVE (another error, or a run
 * failure), 2 usage error, 3 no G6_PROBE_URI, 4 refused (no authenticated
 * principal, more than one, or one that does not hold the role), an invalid
 * plan or role, or a plan whose digest does not match its content.
 */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { MongoClient, ObjectId } from "mongodb";

import { REDACTED, safeLabel } from "./lib/safe-label.mjs";

export const PROBE_COLLECTION = "g6_negative_probe";

const APP_NAME = "g6-negative-probe";
// The plan schema written by scripts/migration/g6-roles.mjs. Spelled out here so
// the probe does not import the generator it is checking.
const PLAN_SCHEMA = "g6-roles/v1";
const UNAUTHORIZED = 13;

const USAGE = `Usage: G6_PROBE_URI=<uri> node scripts/migration/g6-negative-probe.mjs --plan <plan.json> --role <name>

Attempts, as the principal in G6_PROBE_URI, every write the role must not make,
as a no-op, and expects MongoDB code 13 (Unauthorized) for each.

Exit 0 PASS, 1 FAIL or INCONCLUSIVE, 2 usage, 3 no G6_PROBE_URI, 4 refused, or an
invalid plan or one whose digest does not match its content.
`;

/** A plan or role this probe cannot derive targets from. */
class PlanError extends Error {}

/** A refusal to run the probes: the principal is not the one the role names. */
class RefusedError extends Error {}

function checkPlan(plan) {
  const valid =
    plan !== null &&
    typeof plan === "object" &&
    plan.schema === PLAN_SCHEMA &&
    typeof plan.database === "string" &&
    plan.database !== "" &&
    Array.isArray(plan.roles) &&
    plan.roles.every(
      (role) =>
        role !== null &&
        typeof role === "object" &&
        typeof role.role === "string" &&
        Array.isArray(role.privileges) &&
        role.privileges.every(
          (privilege) =>
            privilege !== null &&
            typeof privilege === "object" &&
            privilege.resource !== null &&
            typeof privilege.resource === "object" &&
            Array.isArray(privilege.actions),
        ),
    );
  if (!valid) throw new PlanError(`invalid plan: expected ${PLAN_SCHEMA} with a database and roles`);
  if (typeof plan.digest !== "string" || plan.digest !== planDigest(plan)) {
    throw new PlanError("the plan digest does not match its content; regenerate the plan");
  }
}

/**
 * The plan digest as scripts/migration/lib/g6-roles.mjs computes it: the first
 * 16 hex characters of the SHA-256 of {schema, database, roles}. Spelled out
 * here, like the schema, so the probe does not import the generator.
 */
function planDigest({ schema, database, roles }) {
  return createHash("sha256").update(JSON.stringify({ schema, database, roles })).digest("hex").slice(0, 16);
}

/**
 * Whether `privilege` grants `action` on `database.collection`. A privilege on
 * the whole database (collection "") or on every database (db "") counts, as
 * does anyResource, because the server honours each of them for a collection.
 */
function grants(privilege, action, database, collection) {
  if (!privilege.actions.includes(action)) return false;
  const { resource } = privilege;
  if (resource.anyResource === true) return true;
  const dbMatches = resource.db === database || resource.db === "";
  const collectionMatches = resource.collection === collection || resource.collection === "";
  return dbMatches && collectionMatches;
}

/** Code-point order on collection, then operation, so the output is stable across locales. */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byKey = (a, b) => compare(a.collection, b.collection) || compare(a.op, b.op);

/**
 * The writes `role` must be refused, sorted by collection then operation. The
 * universe is every named collection on the plan database that any role in the
 * plan names, plus the probe collection.
 */
export function probeTargets(plan, role) {
  checkPlan(plan);
  const { database } = plan;
  const entry = plan.roles.find((candidate) => candidate.role === role);
  if (!entry) throw new PlanError("unknown role: not in the plan");

  const universe = new Set([PROBE_COLLECTION]);
  for (const { privileges } of plan.roles) {
    for (const { resource } of privileges) {
      if (resource.db === database && typeof resource.collection === "string" && resource.collection !== "") {
        universe.add(resource.collection);
      }
    }
  }

  const holds = (action, collection) =>
    entry.privileges.some((privilege) => grants(privilege, action, database, collection));
  if (holds("insert", PROBE_COLLECTION)) {
    throw new PlanError("the role holds insert on the probe collection, so the insert probe cannot be refused");
  }

  const targets = [{ collection: PROBE_COLLECTION, op: "insert" }];
  for (const collection of universe) {
    if (!holds("update", collection)) targets.push({ collection, op: "update" });
    if (!holds("remove", collection)) targets.push({ collection, op: "delete" });
  }
  return targets.sort(byKey);
}

function attempt(db, { collection, op }) {
  const target = db.collection(collection);
  if (op === "insert") return target.insertOne({ g6_probe: true });
  if (op === "update") return target.updateOne({ _id: new ObjectId() }, { $set: { g6_probe: true } }, { upsert: false });
  if (op === "delete") return target.deleteOne({ _id: new ObjectId() });
  throw new PlanError("unknown probe operation");
}

/**
 * Attempts every target in order and records how the server answered: denied
 * (code 13), allowed (the call succeeded) or error (anything else, with its
 * numeric code or null). Error messages are dropped: they can quote a host.
 */
export async function runProbes(db, targets) {
  const results = [];
  for (const target of targets) {
    const { collection, op } = target;
    try {
      await attempt(db, target);
      results.push({ collection, op, outcome: "allowed", code: null });
    } catch (error) {
      const code = typeof error?.code === "number" ? error.code : null;
      results.push({ collection, op, outcome: code === UNAUTHORIZED ? "denied" : "error", code });
    }
  }
  return results;
}

/**
 * PASS only when there are results and every one is denied. Any allowed write
 * is FAIL, whatever else happened; anything else is INCONCLUSIVE.
 */
export function probeVerdict(results) {
  if (results.some(({ outcome }) => outcome === "allowed")) return "FAIL";
  if (results.length > 0 && results.every(({ outcome }) => outcome === "denied")) return "PASS";
  return "INCONCLUSIVE";
}

function parseArgs(argv) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) return { help: true };
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag !== "--plan" && flag !== "--role") return null;
    if (flag in values || typeof value !== "string" || value === "" || value.startsWith("-")) return null;
    values[flag] = value;
  }
  if (!values["--plan"] || !values["--role"]) return null;
  return { plan: values["--plan"], role: values["--role"] };
}

async function defaultConnect(uri, options) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000, ...options });
  await client.connect();
  return client;
}

/**
 * The authenticated principal, refusing a connection with none or several, or
 * one that does not hold the probed role (where the plan defines it): probing a
 * role through a principal that lacks it would PASS without testing anything.
 */
async function principalOf(client, { role, db }) {
  const status = await client.db("admin").command({ connectionStatus: 1 });
  const users = status?.authInfo?.authenticatedUsers ?? [];
  if (users.length === 0) throw new RefusedError("no authenticated user on this connection; refusing to probe");
  if (users.length > 1) throw new RefusedError("more than one authenticated user on this connection; refusing to probe");
  const roles = status?.authInfo?.authenticatedUserRoles ?? [];
  if (!roles.some((held) => held?.role === role && (db === undefined || held.db === db))) {
    throw new RefusedError(`the principal does not hold role ${role}; refusing to probe`);
  }
  // User names may be any string, an email address included, so the principal
  // passes through the same redaction rule as the grants census.
  return `${safeLabel(users[0].user) ?? REDACTED}@${safeLabel(users[0].db) ?? REDACTED}`;
}

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  out = (text) => process.stdout.write(text),
  err = (text) => process.stderr.write(`${text}\n`),
  readFile = (path) => readFileSync(path, "utf8"),
  connect = defaultConnect,
} = {}) {
  const args = parseArgs(argv);
  if (args === null) {
    err("g6-negative-probe: unknown or incomplete arguments (values not echoed)");
    err(USAGE.trimEnd());
    return 2;
  }
  if (args.help) {
    out(USAGE);
    return 0;
  }
  const uri = env.G6_PROBE_URI;
  if (typeof uri !== "string" || uri === "") {
    err("g6-negative-probe: G6_PROBE_URI is not set; set it through a hidden prompt, never as an argument");
    return 3;
  }

  let targets;
  let database;
  let digest;
  let entry;
  try {
    let plan;
    try {
      plan = JSON.parse(readFile(args.plan));
    } catch {
      throw new PlanError("the plan file is missing or is not JSON");
    }
    targets = probeTargets(plan, args.role);
    database = plan.database;
    digest = plan.digest;
    entry = plan.roles.find((candidate) => candidate.role === args.role);
  } catch (error) {
    if (!(error instanceof PlanError)) throw error;
    err(`g6-negative-probe: ${error.message}`);
    return 4;
  }

  let client;
  try {
    client = await connect(uri, { appName: APP_NAME });
  } catch (error) {
    err(`g6-negative-probe: could not connect: ${error?.name ?? "error"} (details not echoed)`);
    return 1;
  }
  try {
    const principal = await principalOf(client, entry);
    const results = await runProbes(client.db(database), targets);
    const count = (outcome) => results.filter((result) => result.outcome === outcome).length;
    const verdict = probeVerdict(results);
    out(`principal=${principal}\n`);
    out(
      `role=${args.role} plan=${digest} targets=${results.length} denied=${count("denied")} allowed=${count("allowed")} errors=${count("error")} verdict=${verdict}\n`,
    );
    for (const { collection, op, outcome, code } of results) {
      if (outcome !== "denied") out(`${collection} ${op} ${outcome} ${code ?? "-"}\n`);
    }
    return verdict === "PASS" ? 0 : 1;
  } catch (error) {
    if (error instanceof RefusedError) {
      err(`g6-negative-probe: ${error.message}`);
      return 4;
    }
    // An unexpected error's message could quote a host, so only its type is shown.
    err(`g6-negative-probe: unexpected ${error?.name ?? "error"} (details not echoed)`);
    return 1;
  } finally {
    await client.close().catch(() => {});
  }
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
function startedAsScript() {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.exitCode = await main();
}
