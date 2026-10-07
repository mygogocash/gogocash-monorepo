import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { main } from "../src/cli/role-diff.ts";
import {
  diffRoles,
  formatRoleDiff,
  parseProviderRoles,
  parseRoleManifest,
  parseRoleSnapshot,
} from "../src/roles/role-diff.ts";

// The first ledgered PlanetScale role evidence (#3024 G3, #3014 D4-P):
// gogocash-preview, PlanetScale Postgres 18.6, 2026-10-07, after roles.sql,
// sync-schema.sql, control-schema.sql and roles.sql again were applied as the
// default postgres role. Ledger:
// docs/migration/ledger/entries/2026-10-07-d4p-create-preview-database.md.
//
// The fixture is a transcription of a manual catalog read of pg_roles and
// pg_auth_members, not the output of `roles:diff --print-query`. That read did
// not select rolconnlimit, objects or privileges, so the fixture records
// rolconnlimit as -1 (the manifest sets no limit) and carries no objects or
// privileges: every manifest privilege is deferred here, and grants were read
// separately (see the ledger entry). It holds role names and flags only, no
// hostname, branch, user string or credential.

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = join(
  import.meta.dirname,
  "role-diff-fixtures/preview-2026-10-07.json",
);
const MANIFEST = join(ROOT, "roles/roles.sql");
const PROVIDERS = join(ROOT, "roles/provider-roles.json");

const readJson = (file: string): unknown =>
  JSON.parse(readFileSync(file, "utf8"));

const manifest = () => parseRoleManifest(readFileSync(MANIFEST, "utf8"));
const snapshot = () => parseRoleSnapshot(readJson(FIXTURE));
const providers = () => parseProviderRoles(readJson(PROVIDERS));

const PSCALE_ROLES = [
  "pscale_admin",
  "pscale_exporter",
  "pscale_managed",
  "pscale_pgbouncer",
  "pscale_replication",
  "pscale_replication_ops",
  "pscale_superuser",
];

describe("2026-10-07 gogocash-preview role snapshot", () => {
  it("diffs clean against roles.sql and the committed allowlist", () => {
    const diff = diffRoles(manifest(), snapshot(), providers());
    expect(diff.missingRoles).toEqual([]);
    expect(diff.extraRoles).toEqual([]);
    expect(diff.attributeDrift).toEqual([]);
    expect(diff.missingMemberships).toEqual([]);
    expect(diff.extraMemberships).toEqual([]);
    expect(diff.membershipDrift).toEqual([]);
    expect(diff.missingPrivileges).toEqual([]);
    expect(diff.extraPrivileges).toEqual([]);
    expect(diff.privilegeDrift).toEqual([]);
    expect(diff.ok).toBe(true);
    expect(diff.counts).toMatchObject({
      manifestRoles: 15,
      observedRoles: 39,
      allowlistedRoles: 24,
      observedMemberships: 47,
      allowlistedMemberships: 18,
      creatorAdminGrants: 15,
      observedPrivileges: 0,
    });
    expect(diff.deferredPrivileges.length).toBe(
      diff.counts.manifestPrivileges,
    );
    expect(formatRoleDiff(diff)[0]).toBe("role-diff: PASS");
  });

  it("observes 15 manifest roles, 7 pscale_* roles and 16 pg_* roles", () => {
    const names = snapshot().roles.map((role) => role.name);
    const manifestNames = manifest().roles.map((role) => role.name);
    expect(names.filter((name) => manifestNames.includes(name))).toHaveLength(
      15,
    );
    expect(names.filter((name) => name.startsWith("pscale_"))).toEqual(
      PSCALE_ROLES,
    );
    expect(names.filter((name) => name.startsWith("pg_"))).toHaveLength(16);
    expect(names).toContain("postgres");
    expect(names).toHaveLength(15 + 7 + 16 + 1);
  });

  it("accepts every observed provider role and membership through a verified explicit entry", () => {
    const diff = diffRoles(manifest(), snapshot(), providers());
    for (const role of diff.allowlistedRoles) {
      expect(role.status, role.name).toBe("verified");
    }
    for (const row of diff.allowlistedMemberships) {
      expect(row.source, `${row.member} in ${row.role}`).not.toBe(
        "provider_only",
      );
      expect(row.status, `${row.member} in ${row.role}`).toBe("verified");
    }
    // provider_only_roles is a safety margin, not what makes this PASS.
    const strict = diffRoles(manifest(), snapshot(), {
      ...providers(),
      providerOnlyRoles: [],
    });
    expect(strict.ok).toBe(true);
  });

  it("records postgres reaching pg_signal_backend through pscale_superuser, not directly", () => {
    const rows = snapshot().memberships;
    const has = (role: string, member: string) =>
      rows.some((row) => row.role === role && row.member === member);
    expect(has("pg_signal_backend", "postgres")).toBe(false);
    expect(has("pscale_superuser", "postgres")).toBe(true);
    expect(has("pg_signal_backend", "pscale_superuser")).toBe(true);
    const allowlist = providers();
    expect(
      allowlist.memberships.some(
        (row) => row.role === "pg_signal_backend" && row.member === "postgres",
      ),
    ).toBe(false);
    expect(allowlist.memberships).toContainEqual({
      role: "pscale_superuser",
      member: "postgres",
      source: "planetscale",
      status: "verified",
    });
  });

  it("shows the default postgres role is a non-superuser creator", () => {
    const postgres = snapshot().roles.find((role) => role.name === "postgres");
    expect(postgres?.attributes.SUPERUSER).toBe(false);
    expect(postgres?.attributes.CREATEROLE).toBe(true);
    const creator = snapshot().memberships.filter(
      (row) => row.member === "postgres" && row.role !== "pscale_superuser",
    );
    expect(creator.map((row) => row.role).sort()).toEqual(
      manifest()
        .roles.map((role) => role.name)
        .sort(),
    );
    for (const row of creator) {
      expect(row).toMatchObject({ admin: true, inherit: false, set: false });
    }
    expect(providers().creatorAdminGrants).toMatchObject({
      member: "postgres",
      status: "verified",
    });
  });

  it("fails without the PlanetScale allowlist entries", () => {
    const allowlist = providers();
    const diff = diffRoles(manifest(), snapshot(), {
      ...allowlist,
      roles: allowlist.roles.filter(
        (role) => role.source !== "planetscale" || role.name === "postgres",
      ),
      memberships: allowlist.memberships.filter(
        (row) => row.source !== "planetscale",
      ),
      providerOnlyRoles: [],
    });
    expect(diff.ok).toBe(false);
    expect(diff.extraRoles).toEqual(PSCALE_ROLES);
  });

  it("passes through the roles:diff CLI", () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = main(["--snapshot", FIXTURE], {
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    expect(err).toEqual([]);
    expect(code).toBe(0);
    expect(out[0]).toBe("role-diff: PASS");
  });
});
