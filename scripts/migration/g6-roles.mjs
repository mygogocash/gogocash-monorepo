#!/usr/bin/env node
/**
 * g6-roles — least-privilege MongoDB role definitions from a writer map
 * (#3015, plan G6).
 *
 * WHY. Every consumer reaches MongoDB as the template root user, so no write
 * can be fenced and no negative probe can prove a consumer is confined. G6
 * gives each consumer its own role. This CLI prints those roles for review
 * (the JSON plan, whose digest a later apply step confirms) or as a mongosh
 * script that applies them.
 *
 * WHAT IT READS. A writer map (`g6-writer-map/v1`) from --writer-map, or, by
 * default, the interim map derived from the committed code contracts in
 * packages/db/contracts/code, where the API and the worker write every
 * collection. With either map it also reads the committed ops-run step
 * manifests (apps/ops-run/manifests/*.json): gogocash_ops_rw gets find and
 * update on each collection an ops-run DML step writes, and nothing on the
 * cluster (the ops-run DDL commands belong to the separate gogocash_ops_ddl
 * role). It is dependency-free and makes no network or database call.
 *
 * WHAT IT WRITES. To stdout, the role plan (`g6-roles/v1`) or the mongosh
 * script; to stderr, one line with the role count, the collection count, the
 * ops-run grant count and the digest. Role definitions only: never a login
 * identity, a credential or a connection string. Rules are in
 * scripts/migration/lib/g6-roles.mjs and scripts/migration/lib/g6-ops-grants.mjs.
 *
 * USAGE.
 *   node scripts/migration/g6-roles.mjs --database <name> [--writer-map <file>] [--format plan|mongosh]
 *   node scripts/migration/g6-roles.mjs --database gogocash > g6-plan.json
 *   node scripts/migration/g6-roles.mjs --database gogocash --format mongosh > g6-roles.js
 *
 * Errors name the rule that failed and never echo an argument or the content
 * of the map or a manifest. Exit 0 done, 1 invalid input (an unreadable or
 * malformed map or ops-run manifest, or a database or map that breaks a rule),
 * 2 a usage error.
 */
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  G6RoleError,
  buildRolePlan,
  renderMongoshScript,
  writerMapFromContracts,
} from "./lib/g6-roles.mjs";
import { opsRunGrants } from "./lib/g6-ops-grants.mjs";

const USAGE = `Usage:
  node scripts/migration/g6-roles.mjs --database <name> [--writer-map <file>] [--format plan|mongosh]

  --database <name>    the application database the roles cover (required;
                       not admin, local or config)
  --writer-map <file>  a g6-writer-map/v1 JSON file (default: the interim map
                       from packages/db/contracts/code)
  --format plan        print the role plan as JSON (default)
  --format mongosh     print a mongosh script that creates or updates the roles

  With either map, gogocash_ops_rw also gets find and update on each collection
  named by the ops-run step manifests (apps/ops-run/manifests/*.json).
`;

const FLAGS = new Set(["--database", "--writer-map", "--format"]);
const FORMATS = new Set(["plan", "mongosh"]);

class CliInputError extends Error {}

/** Parsed options, or null for a usage error. */
function parseArgs(argv) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    return { help: true };
  }
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (
      !FLAGS.has(flag) ||
      values.has(flag) ||
      value === undefined ||
      value.startsWith("--")
    ) {
      return null;
    }
    values.set(flag, value);
  }
  const format = values.get("--format") ?? "plan";
  if (!values.has("--database") || !FORMATS.has(format)) return null;
  return {
    help: false,
    database: values.get("--database"),
    writerMapPath: values.get("--writer-map"),
    format,
  };
}

function readWriterMap(readFile, path) {
  let text;
  try {
    text = readFile(path);
  } catch {
    throw new CliInputError("--writer-map file: cannot be read");
  }
  try {
    return JSON.parse(text);
  } catch {
    // JSON.parse quotes the input in its message, so it is not passed on.
    throw new CliInputError("--writer-map file: not valid JSON");
  }
}

export async function main({
  argv = process.argv.slice(2),
  out = (text) => process.stdout.write(text),
  err = (text) => process.stderr.write(`${text}\n`),
  readFile = (path) => readFileSync(path, "utf8"),
  loadOpsGrants = opsRunGrants,
} = {}) {
  const args = parseArgs(argv);
  if (args === null) {
    err(
      "g6-roles: unknown, repeated or incomplete arguments (values not echoed)",
    );
    err(USAGE.trimEnd());
    return 2;
  }
  if (args.help) {
    out(USAGE);
    return 0;
  }
  try {
    const writerMap =
      args.writerMapPath === undefined
        ? writerMapFromContracts()
        : readWriterMap(readFile, args.writerMapPath);
    const opsGrants = loadOpsGrants();
    const plan = buildRolePlan(writerMap, {
      database: args.database,
      opsGrants,
    });
    out(
      args.format === "mongosh"
        ? renderMongoshScript(plan)
        : `${JSON.stringify(plan, null, 2)}\n`,
    );
    err(
      `g6-roles: ${plan.roles.length} roles over ${Object.keys(writerMap.collections).length} collections, ${opsGrants.length} ops-run grants, digest ${plan.digest}`,
    );
    return 0;
  } catch (error) {
    if (error instanceof G6RoleError || error instanceof CliInputError) {
      err(`g6-roles: ${error.message}`);
      return 1;
    }
    // An unexpected error's message could quote input, so only its type is shown.
    err(`g6-roles: unexpected ${error?.name ?? "error"} (details not echoed)`);
    return 1;
  }
}

// Real paths: Node resolves symlinks in import.meta.url but not in argv[1].
function startedAsScript() {
  try {
    return (
      realpathSync(process.argv[1] ?? "") ===
      realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  process.exitCode = await main();
}
