/**
 * g6-roles-create and g6-roles-revoke on a real replica set (#3042, #3015):
 * dry-run by default, a stale digest writes nothing, a fresh apply creates
 * then updates then revokes the locked plan roles, and a re-plan is empty.
 * Outputs stay value-free. Synthetic data only.
 */

import assert from "node:assert/strict";

import type { Db } from "mongodb";

import { opsRunGrants } from "../../../../scripts/migration/lib/g6-ops-grants.mjs";
import { buildRolePlan, roleCommands, writerMapFromContracts } from "../../../../scripts/migration/lib/g6-roles.mjs";
import type { CommandDocument } from "../../src/types.ts";
import { APPLY, DRY, EXIT, digestOf, openRs0, rs0Test } from "./harness.ts";

interface PlanRole {
  role: string;
  privileges: unknown[];
}
interface Plan {
  digest: string;
  roles: PlanRole[];
}

const lockCollections = (): string[] =>
  Object.keys((writerMapFromContracts() as { collections: Record<string, unknown> }).collections);

function planOver(database: string, collections: readonly string[] = lockCollections()): Plan {
  const map = writerMapFromContracts(collections.map((collection) => ({ namespace: { collection } })));
  return buildRolePlan(map, { database, opsGrants: opsRunGrants() }) as unknown as Plan;
}

async function dropPlanRoles(admin: Db, names: readonly string[]): Promise<void> {
  const { roles } = (await admin.command({ rolesInfo: 1 })) as { roles: Array<{ role: string }> };
  for (const { role } of roles) if (names.includes(role)) await admin.command({ dropRole: role });
}

const SECRET_PATTERN = /mongodb(\+srv)?:\/\/|pwd|password|"privileges"\s*:/i;

rs0Test("g6-roles-create/revoke on rs0: stale digest refused, create then update then revoke, re-plan empty, value-free", async () => {
  const rs0 = await openRs0("opsrun_g6roles");
  const admin = rs0.client.db("admin");
  const plan = planOver(rs0.database);
  const names = plan.roles.map(({ role }) => role);
  await dropPlanRoles(admin, names);

  try {
    // A write so listDatabases names the target (dropDatabase left it absent).
    await rs0.db.collection("users").insertOne({ synthetic: true });

    // Dry-run with no plan roles present: every role is a create.
    const dry = await rs0.run(["g6-roles-create", ...DRY]);
    assert.equal(dry.code, EXIT.OK, dry.stderr);
    assert.match(dry.stdout, new RegExp(`"plan_digest": "${plan.digest}"`));
    assert.match(dry.stdout, /"roles_to_create":\s*\d+/);
    assert.match(dry.stdout, /"roles_to_update":\s*0/);
    assert.doesNotMatch(dry.stdout + dry.stderr, SECRET_PATTERN);
    assert.deepEqual(rs0.writesSent(), [], "a dry-run sends no write");
    const stale = digestOf(dry.stdout);

    // A partial out-of-band create moves the digest.
    const firstRole = names[0]!;
    const firstCreate = roleCommands(plan, new Set()).find(
      (command: CommandDocument) => "createRole" in command && command.createRole === firstRole,
    ) as CommandDocument;
    await admin.command(firstCreate);
    const refused = await rs0.run(["g6-roles-create", ...APPLY, "--confirm-plan-digest", stale]);
    assert.equal(refused.code, EXIT.DIGEST_MISMATCH, refused.stderr);
    assert.deepEqual(
      rs0.writesSent(),
      [],
      "a stale digest sends no createRole",
    );

    const fresh = digestOf(refused.stdout);
    const created = await rs0.run(["g6-roles-create", ...APPLY, "--confirm-plan-digest", fresh]);
    assert.equal(created.code, EXIT.OK, created.stderr);
    assert.match(created.stdout, /roles_created/);
    assert.ok(rs0.writesSent().every((name) => name === "createRole" || name === "updateRole"));
    assert.doesNotMatch(created.stdout + created.stderr, SECRET_PATTERN);

    // Re-plan is empty; drift PASSes.
    const empty = await rs0.run(["g6-roles-create", ...DRY]);
    assert.equal(empty.code, EXIT.OK, empty.stderr);
    assert.match(empty.stdout, /"roles_to_create":\s*0/);
    assert.match(empty.stdout, /"roles_to_update":\s*0/);
    assert.match(empty.stdout, /"changes":\s*\[\]/);
    const drift = await rs0.run(["g6-roles-drift", ...DRY]);
    assert.equal(drift.code, EXIT.OK, drift.stderr);
    assert.match(drift.stdout, /^check: PASS$/m);

    // Drift one role, then create updates it.
    await admin.command({
      grantPrivilegesToRole: "gogocash_ops_rw",
      privileges: [{ resource: { db: rs0.database, collection: "users" }, actions: ["insert"] }],
    });
    const updateDry = await rs0.run(["g6-roles-create", ...DRY]);
    assert.equal(updateDry.code, EXIT.OK, updateDry.stderr);
    assert.match(updateDry.stdout, /"roles_to_create":\s*0/);
    assert.match(updateDry.stdout, /"roles_to_update":\s*1/);
    const updated = await rs0.run(["g6-roles-create", ...APPLY, "--confirm-plan-digest", digestOf(updateDry.stdout)]);
    assert.equal(updated.code, EXIT.OK, updated.stderr);
    assert.match(updated.stdout, /roles_updated/);
    assert.equal((await rs0.run(["g6-roles-drift", ...DRY])).code, EXIT.OK);

    // Revoke: dry-run lists plan roles, stale digest refused, apply drops them.
    const revokeDry = await rs0.run(["g6-roles-revoke", ...DRY]);
    assert.equal(revokeDry.code, EXIT.OK, revokeDry.stderr);
    assert.match(revokeDry.stdout, new RegExp(`"plan_digest": "${plan.digest}"`));
    assert.match(revokeDry.stdout, /"roles_to_drop":\s*\[/);
    assert.doesNotMatch(revokeDry.stdout + revokeDry.stderr, SECRET_PATTERN);
    const revokeStale = digestOf(revokeDry.stdout);

    // Drop one role out of band so the digest moves.
    const dropsBefore = rs0.calls.filter((c) => c.command === "dropRole").length;
    await admin.command({ dropRole: names[0]! });
    const revokeRefused = await rs0.run(["g6-roles-revoke", ...APPLY, "--confirm-plan-digest", revokeStale]);
    assert.equal(revokeRefused.code, EXIT.DIGEST_MISMATCH, revokeRefused.stderr);
    assert.equal(
      rs0.calls.filter((c) => c.command === "dropRole").length,
      dropsBefore,
      "a stale digest sends no dropRole",
    );

    const callsBefore = rs0.calls.length;
    const revoked = await rs0.run(["g6-roles-revoke", ...APPLY, "--confirm-plan-digest", digestOf(revokeRefused.stdout)]);
    assert.equal(revoked.code, EXIT.OK, revoked.stderr);
    assert.match(revoked.stdout, /roles_dropped/);
    const drops = rs0.calls.slice(callsBefore).filter((c) => c.command === "dropRole");
    assert.ok(drops.length > 0, "apply sends dropRole");
    assert.ok(drops.every((c) => c.database === "admin"));
    assert.doesNotMatch(revoked.stdout + revoked.stderr, SECRET_PATTERN);

    const revokeEmpty = await rs0.run(["g6-roles-revoke", ...DRY]);
    assert.equal(revokeEmpty.code, EXIT.OK, revokeEmpty.stderr);
    assert.match(revokeEmpty.stdout, /"roles_to_drop":\s*\[\]/);

    // Idempotent empty revoke apply.
    const revokeAgain = await rs0.run(["g6-roles-revoke", ...APPLY, "--confirm-plan-digest", digestOf(revokeEmpty.stdout)]);
    assert.equal(revokeAgain.code, EXIT.OK, revokeAgain.stderr);

    const { roles } = (await admin.command({ rolesInfo: 1 })) as { roles: Array<{ role: string }> };
    assert.deepEqual(
      roles.map((r) => r.role).filter((name) => names.includes(name)),
      [],
      "no plan role remains after revoke",
    );
  } finally {
    await dropPlanRoles(admin, names);
    await rs0.close();
  }
});
