// Writes the admin read model's grant artefacts (W1 S4a, gap 4) from the
// owned-function declarations (src/roles/definers.ts): the ADMIN DEFINER
// GRANTS block of roles/roles.sql and the ownership hand-off
// roles/admin-definer-owner.sql (src/roles/admin-definer-grants.ts).
//
//   node src/cli/generate-admin-definers.ts            rewrite both
//   node src/cli/generate-admin-definers.ts --check    exit 1 if either is stale
//
// Run from packages/db. --roles and --owner point at other files (for
// tests). Output is deterministic and value-free: it changes only when a
// declaration or the generator changes. Only the lines between the markers
// of roles.sql are rewritten; the rest of the file is left as it is.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AdminDefinerError,
  adminOwnedFunctions,
  adminRwGrantManifest,
  extractAdminDefinerGrantSql,
  generateAdminDefinerGrantSql,
  generateAdminDefinerOwnerSql,
  spliceAdminDefinerGrantSql,
} from "../roles/admin-definer-grants.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

class UsageError extends Error {}
class InputError extends Error {}

interface Options {
  readonly check: boolean;
  readonly roles: string;
  readonly owner: string;
}

function parseArgs(argv: readonly string[]): Options {
  let check = false;
  const paths: Record<string, string> = {
    "--roles": join(PACKAGE_ROOT, "roles/roles.sql"),
    "--owner": join(PACKAGE_ROOT, "roles/admin-definer-owner.sql"),
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--check") check = true;
    else if (arg in paths && argv[index + 1] !== undefined) {
      paths[arg] = resolve(argv[index + 1]!);
      index += 1;
    } else throw new UsageError();
  }
  return { check, roles: paths["--roles"]!, owner: paths["--owner"]! };
}

/** A path for messages: relative to packages/db when inside it. */
function show(path: string): string {
  const rel = relative(PACKAGE_ROOT, path);
  return rel.startsWith("..") ? path : rel;
}

function writeAtomically(path: string, content: string): void {
  const temporary = join(dirname(path), `.${process.pid}.admin-definers.tmp`);
  writeFileSync(temporary, content);
  renameSync(temporary, path);
}

export function main(argv: readonly string[], io: { out: (line: string) => void; err: (line: string) => void }): number {
  try {
    const options = parseArgs(argv);
    if (!existsSync(options.roles)) throw new InputError(`${show(options.roles)} is missing`);
    const rolesSql = readFileSync(options.roles, "utf8");
    if (extractAdminDefinerGrantSql(rolesSql) === null) {
      throw new InputError(`${show(options.roles)} has no single pair of ADMIN DEFINER GRANTS markers`);
    }
    const owned = adminOwnedFunctions();
    const block = generateAdminDefinerGrantSql(owned);
    const ownerSql = generateAdminDefinerOwnerSql(owned);
    const summary = `owned functions ${owned.length}, entry points ${adminRwGrantManifest(owned).execute.length}`;
    if (options.check) {
      const problems: string[] = [];
      if (extractAdminDefinerGrantSql(rolesSql) !== block) problems.push(`admin-definers: stale ${show(options.roles)} (ADMIN DEFINER GRANTS block)`);
      if (!existsSync(options.owner) || readFileSync(options.owner, "utf8") !== ownerSql) problems.push(`admin-definers: stale ${show(options.owner)}`);
      if (problems.length > 0) {
        for (const problem of problems) io.err(problem);
        io.err("admin-definers: run node src/cli/generate-admin-definers.ts from packages/db and commit the result");
        return 1;
      }
      io.out(`admin-definers: up to date (${summary})`);
      return 0;
    }
    writeAtomically(options.roles, spliceAdminDefinerGrantSql(rolesSql, block));
    writeAtomically(options.owner, ownerSql);
    io.out(`admin-definers: wrote ${show(options.roles)} and ${show(options.owner)} (${summary})`);
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err("usage: generate-admin-definers [--check] [--roles <roles.sql>] [--owner <admin-definer-owner.sql>]");
      return 2;
    }
    if (error instanceof InputError) {
      io.err(`admin-definers: ${error.message}`);
      return 2;
    }
    if (error instanceof AdminDefinerError) {
      io.err(error.message);
      return 2;
    }
    throw error;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  });
}
