// Diffs the G3 role manifest (#3024) against an observed role snapshot.
//
//   node src/cli/role-diff.ts --print-query
//       print the snapshot SELECT (pg_roles, pg_auth_members, ACLs) for psql
//   node src/cli/role-diff.ts --snapshot <json | -> [--manifest <sql>]
//       [--providers <json>] [--json]
//       exit 0 when the snapshot matches, 1 on any drift, 2 on bad input
//
// --manifest defaults to roles/roles.sql and --providers to
// roles/provider-roles.json in this package; relative paths resolve from the
// working directory, which is packages/db under `npm run roles:diff`.
// `--snapshot -` reads stdin. The tool takes no connection string and never
// connects to a database: the founder runs the query with psql and hands the
// JSON over. Output holds role names, attribute names, options, counts and
// SHA-256 digests of the three inputs, never a value from the database.
// Privilege GRANTs are compared; a missing grant whose object is absent
// or in pg_catalog is deferred, not FAIL. provider_only_roles extra
// memberships (including ADMIN) between those names and other allowlisted
// non-manifest roles are accepted.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  diffRoles,
  formatRoleDiff,
  parseProviderRoles,
  parseRoleManifest,
  parseRoleSnapshot,
  RoleDiffError,
  type RoleDiff,
  SNAPSHOT_QUERY,
} from "../roles/role-diff.ts";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

class UsageError extends Error {}
class InputError extends Error {}

interface Options {
  readonly printQuery: boolean;
  readonly json: boolean;
  readonly manifest: string;
  readonly providers: string;
  readonly snapshot: string | null;
}

function parseArgs(argv: readonly string[]): Options {
  let printQuery = false;
  let json = false;
  const paths: Record<string, string | null> = {
    "--manifest": join(PACKAGE_ROOT, "roles/roles.sql"),
    "--providers": join(PACKAGE_ROOT, "roles/provider-roles.json"),
    "--snapshot": null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--print-query") printQuery = true;
    else if (arg === "--json") json = true;
    else if (arg in paths && argv[index + 1] !== undefined) {
      const value = argv[index + 1]!;
      paths[arg] = arg === "--snapshot" && value === "-" ? "-" : resolve(value);
      index += 1;
    } else throw new UsageError();
  }
  if (!printQuery && paths["--snapshot"] === null) throw new UsageError();
  return {
    printQuery,
    json,
    manifest: paths["--manifest"]!,
    providers: paths["--providers"]!,
    snapshot: paths["--snapshot"] ?? null,
  };
}

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

function readText(flag: string, path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new InputError(`INPUT_MISSING ${flag} ${path}`);
  }
}

/** JSON.parse without its error message, which quotes the input. */
function parseJson(
  code: "PROVIDERS_INVALID" | "SNAPSHOT_INVALID",
  text: string,
): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new RoleDiffError(code, "not valid JSON");
  }
}

function report(diff: RoleDiff, inputs: Record<string, string>) {
  return {
    tool: "role-diff",
    format: 1,
    result: diff.ok ? "PASS" : "FAIL",
    target: diff.target,
    inputs,
    counts: {
      manifest_roles: diff.counts.manifestRoles,
      manifest_memberships: diff.counts.manifestMemberships,
      manifest_privileges: diff.counts.manifestPrivileges,
      observed_roles: diff.counts.observedRoles,
      observed_memberships: diff.counts.observedMemberships,
      observed_privileges: diff.counts.observedPrivileges,
      allowlisted_roles: diff.counts.allowlistedRoles,
      allowlisted_memberships: diff.counts.allowlistedMemberships,
      creator_admin_grants: diff.counts.creatorAdminGrants,
      deferred_privileges: diff.counts.deferredPrivileges,
    },
    missing_roles: diff.missingRoles,
    extra_roles: diff.extraRoles,
    attribute_drift: diff.attributeDrift,
    missing_memberships: diff.missingMemberships,
    extra_memberships: diff.extraMemberships,
    membership_drift: diff.membershipDrift,
    missing_privileges: diff.missingPrivileges,
    extra_privileges: diff.extraPrivileges,
    privilege_drift: diff.privilegeDrift,
    deferred_privileges: diff.deferredPrivileges,
    expired_valid_until: diff.expiredValidUntil,
    allowlisted_roles: diff.allowlistedRoles,
    allowlisted_memberships: diff.allowlistedMemberships,
    creator_admin_grants: diff.creatorAdminGrants,
  };
}

export function main(
  argv: readonly string[],
  io: {
    out: (line: string) => void;
    err: (line: string) => void;
    stdin?: () => string;
  },
): number {
  try {
    const options = parseArgs(argv);
    if (options.printQuery) {
      io.out(SNAPSHOT_QUERY.trimEnd());
      return 0;
    }
    const manifestText = readText("--manifest", options.manifest);
    const providersText = readText("--providers", options.providers);
    let snapshotText: string;
    if (options.snapshot === "-") {
      try {
        snapshotText = io.stdin ? io.stdin() : readFileSync(0, "utf8");
      } catch {
        throw new InputError("INPUT_MISSING --snapshot stdin");
      }
    } else snapshotText = readText("--snapshot", options.snapshot!);

    const diff = diffRoles(
      parseRoleManifest(manifestText),
      parseRoleSnapshot(parseJson("SNAPSHOT_INVALID", snapshotText)),
      parseProviderRoles(parseJson("PROVIDERS_INVALID", providersText)),
    );
    if (options.json) {
      const inputs = {
        manifest_sha256: sha256(manifestText),
        providers_sha256: sha256(providersText),
        snapshot_sha256: sha256(snapshotText),
      };
      io.out(JSON.stringify(report(diff, inputs), null, 2));
    } else {
      for (const line of formatRoleDiff(diff)) io.out(line);
    }
    return diff.ok ? 0 : 1;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(
        "usage: role-diff --snapshot <json|-> [--manifest <sql>] [--providers <json>] [--json] | role-diff --print-query",
      );
      return 2;
    }
    if (error instanceof InputError || error instanceof RoleDiffError) {
      io.err(`role-diff: ${error.message}`);
      return 2;
    }
    throw error;
  }
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main(process.argv.slice(2), {
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  });
}
