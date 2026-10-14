// The D4-P run runbook (#3014): Postgres 18, archive-meta in the loader
// image, deferred uniques, and the flip/rollback libraries from #3280.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RUNBOOK = fileURLToPath(new URL("../../../docs/migration/d4p-run-runbook.md", import.meta.url));
const CHECKLIST = fileURLToPath(new URL("../../../docs/migration/d4p-preview-checklist.md", import.meta.url));
const INDEX = fileURLToPath(new URL("../../../docs/migration/README.md", import.meta.url));
const G3 = fileURLToPath(new URL("../../../docs/migration/g3-checklist.md", import.meta.url));
const FOUNDER = fileURLToPath(new URL("../../../docs/migration/founder-runbook-2026-10-08.md", import.meta.url));

const read = (path) => readFileSync(path, "utf8");

test("the D4-P run runbook targets PlanetScale Postgres 18, not 17", () => {
  const text = read(RUNBOOK);
  assert.match(text, /PlanetScale Postgres\s+18/);
  assert.doesNotMatch(text, /PlanetScale Postgres\s+17/);
});

test("section 0 marks archive-meta, deferred uniques, and the #3280 planners as built", () => {
  const text = read(RUNBOOK);
  const table = text.slice(text.indexOf("## 0. "), text.indexOf("## 1. "));
  assert.match(table, /Where `archive-meta` runs[\s\S]*Built/);
  assert.doesNotMatch(table, /lacks `packages\/data-model\/bin\/archive-meta\.ts`/);
  assert.match(table, /Holding the loader's post-load uniques[\s\S]*Built/);
  assert.match(table, /`--defer-uniques`/);
  assert.match(
    table,
    /The flip planner, the rollback planner and `reverse-run`[\s\S]*`reverse-run` built \(#3282\)[\s\S]*built as libraries \(#3280\)[\s\S]*`apps\/sync-bridge\/bin\/flip\.ts` \(#3389\)/,
  );
  assert.match(table, /The stray-write detector wired into the forward run[\s\S]*Built \(#3291/);
  assert.doesNotMatch(table, /Not built: #3016 V6b, V6c and W1/);
  assert.doesNotMatch(table, /Not built \(#3016 V5b\)/);
});

test("section 4 names the loader archive-meta runner and --defer-uniques for Q4", () => {
  const text = read(RUNBOOK);
  const section = text.slice(text.indexOf("## 4. "), text.indexOf("## 5. "));
  assert.match(section, /migration-loader archive-meta --archive/);
  assert.match(section, /packages\/data-model\/bin\/archive-meta\.ts/);
  assert.match(section, /`--defer-uniques`/);
  assert.doesNotMatch(section, /Two gaps remain \(founder question 4\)/);
});

test("section 4 defines the run-start ledger sequence ending at d4p-exit", () => {
  const text = read(RUNBOOK);
  const section = text.slice(text.indexOf("## 4. "), text.indexOf("## 5. "));
  assert.match(section, /Run start: how the 7-day run is recorded/);
  assert.match(section, /`d4-seed-archive`/);
  assert.match(section, /`d4-seed-load`/);
  assert.match(section, /`d4-stream-open`/);
  assert.match(section, /Counting nights begin/);
  const exit = text.slice(text.indexOf("## 12. "), text.indexOf("## Ledger steps"));
  assert.match(exit, /d4-exit-status\.mjs/);
  assert.match(exit, /`d4p-exit`/);
  assert.match(exit, /run-start/);
});

test("section 7.5 documents S4/S5 PITR on a throwaway branch and the preview restore drill", () => {
  const text = read(RUNBOOK);
  assert.match(text, /## 7\.5 S4\/S5: PlanetScale PITR onto a throwaway branch/);
  assert.match(text, /pg-restore-drill-preview\.yml/);
  assert.match(text, /Never on a schedule, push or PR/);
  assert.match(text, /spike-pitr\.ts/);
  assert.match(text, /throwaway/);
});

test("section 5 load/verify flags match the loader CLI, including apply-uniques after wait-past", () => {
  const text = read(RUNBOOK);
  const section = text.slice(text.indexOf("## 5. "), text.indexOf("## 6. "));
  assert.match(section, /migration-loader load/);
  assert.match(section, /--expect-db test/);
  assert.match(section, /--target psql/);
  assert.match(section, /--hmac-key-file/);
  assert.match(section, /migration-loader verify/);
  assert.match(section, /apply-uniques/);
  assert.match(section, /pg_trgm/);
  assert.doesNotMatch(section, /the list is empty/);
  assert.match(section, /etl-load-open\.sql/);
  assert.match(section, /etl-load-defaults\.sql/);
  assert.match(section, /etl-load-close\.sql/);
  assert.match(section, /re-apply `roles\.sql`/);
  assert.match(section, /founder decision/);
  assert.match(section, /same `roles\.sql`/);
  assert.match(section, /-d "\$PGDATABASE"/);
  assert.match(section, /FOR ROLE etl_loader/);
  assert.match(section, /USAGE as well as CREATE/);
});

test("section 6 status waits name --timeout", () => {
  const text = read(RUNBOOK);
  const section = text.slice(text.indexOf("## 6. "), text.indexOf("## 7. "));
  assert.match(section, /status --wait-lag-zero --timeout/);
  assert.match(section, /status --wait-past .* --timeout/);
});

test("docs/migration/README.md is Mongo → PlanetScale Postgres, not Neon", () => {
  const text = read(INDEX);
  assert.match(text, /^# Mongo → PlanetScale Postgres migration$/m);
  assert.doesNotMatch(text, /^# Mongo → Neon migration$/m);
});

test("the D4-P checklist still names Postgres 18", () => {
  assert.match(read(CHECKLIST), /PlanetScale Postgres 18/);
});

test("the D4-P checklist seed omits purge-before-migrate paths", () => {
  assert.match(read(CHECKLIST), /purge-before-migrate/);
  assert.match(read(CHECKLIST), /purged-path-present/);
});

test("section 5 re-applies the ownership hand-off after every roles.sql apply", () => {
  const section = read(RUNBOOK).slice(read(RUNBOOK).indexOf("## 5. "), read(RUNBOOK).indexOf("## 6. "));
  const reapply = section.indexOf("-f packages/db/roles/roles.sql");
  const handOff = section.indexOf("-f packages/db/roles/admin-definer-owner.sql");
  assert.ok(reapply >= 0, "section 5 re-applies roles.sql");
  assert.ok(handOff > reapply, "the hand-off follows the roles.sql re-apply, as the same psql form");
  assert.match(section, /-d "\$PGDATABASE" -f packages\/db\/roles\/admin-definer-owner\.sql/);
  assert.match(section, /`roles\.sql` grants each caller EXECUTE before ownership moves/);
});

test("the D4-P checklist counts the manifest's roles and compares privileges", () => {
  const text = read(CHECKLIST);
  // The count follows packages/db/roles/roles.sql: 16 after #3398, 17 since
  // W1 S4a added admin_fn_owner, 18 since W1 S4b added public_fn_owner.
  const manifest = read(fileURLToPath(new URL("../../../packages/db/roles/roles.sql", import.meta.url)));
  const roles = manifest.match(/^\s*CREATE ROLE \w+/gm) ?? [];
  assert.equal(roles.length, 18, "roles.sql changed its role count: update the D4-P checklist and this pin together");
  assert.match(text, new RegExp(`\\*\\*${roles.length} roles\\*\\*`));
  assert.match(text, /admin_fn_owner/);
  // The redaction guard (scripts/check-migration-docs.mjs) keeps the word
  // "public" out of this checklist, so it names the W1 S4b owner by its
  // slice, and G3 step 5, which it links, names the role.
  assert.match(text, /owner of the customer-api read\s+functions from W1 S4b/);
  assert.match(read(G3), /`public_fn_owner` \(W1 S4b\)/);
  assert.match(text, /admin-definer-owner\.sql/);
  assert.match(text, /erasure_orchestrator/);
  assert.match(text, /before any load/);
  assert.match(text, /roles, attributes, memberships \*\*and\*\* privileges/);
  assert.doesNotMatch(text, /creates 15 roles/);
  assert.doesNotMatch(text, /privileges are not compared/);
  assert.match(text, /35621f87297e1dd4/);
  assert.match(text, /Mongo G6 role-plan digest/);
});

test("the founder runbook's roles:diff PASS names the manifest's role count", () => {
  const manifest = read(fileURLToPath(new URL("../../../packages/db/roles/roles.sql", import.meta.url)));
  const roles = manifest.match(/^\s*CREATE ROLE \w+/gm) ?? [];
  assert.match(read(FOUNDER), new RegExp(`Expect ${roles.length} manifest roles, including`));
});


test("the storage baseline precedes the image-enabled barrier in both founder paths", () => {
  const section = read(RUNBOOK).split("## 3. ")[1].split("## 4. ")[0];
  const baseline = section.indexOf("1. **The baseline");
  const barrier = section.indexOf("2. **Then create `sync_barrier`");
  assert.ok(baseline >= 0 && barrier > baseline);
  assert.match(section, /already has images, stop/);
  assert.match(section, /Do not disable images/);
  const founder = read(fileURLToPath(new URL("../../../docs/migration/founder-runbook-2026-10-08.md", import.meta.url)));
  assert.match(founder, /first record the D4-P before-images[\s\S]*?baseline[\s\S]*?then create it/);
});

test("preview app writes cannot be replaced by the throwaway workload", () => {
  const section = read(RUNBOOK).split("## 3. ")[1].split("## 4. ")[0];
  assert.match(section, /mongo-preview database `test`/);
  assert.match(section, /throwaway-server guard refuses a server holding `test`/);
  assert.match(section, /Do not weaken that guard/);
  assert.doesNotMatch(section, /Prefer\s+the gated preview workload/);
  assert.match(read(CHECKLIST), /still refuses any server holding the application database\s+`test`/);
  const failover = read(RUNBOOK).split("## 9. ")[1].split("## 10. ")[0];
  assert.doesNotMatch(failover, /preview journeys, or the workload/);
});

test("deferred unique DDL after ownership return is held for a founder decision", () => {
  const section = read(RUNBOOK).split("## 5. ")[1].split("## 6. ")[0];
  assert.match(section, /Blocked pending founder choice/);
  assert.match(section, /reassigned the tables to `postgres`/);
  assert.match(section, /`verify_ro` has SELECT only/);
  assert.match(section, /Reopening CREATE alone\s+does not restore table ownership/);
  assert.match(section, /Owner-run completion/);
  assert.match(section, /Scoped loader completion/);
  assert.match(section, /No option is selected or executed/);
});

test("bridge schema objects exist before existence-guarded role grants attach", () => {
  const section = read(RUNBOOK).split("## 6. ")[1].split("## 7. ")[0];
  const sync = section.indexOf("`apps/sync-bridge/src/state/sync-schema.sql`");
  const control = section.indexOf("`apps/sync-bridge/src/state/control-schema.sql`");
  const roles = section.indexOf("`packages/db/roles/roles.sql`");
  assert.ok(sync >= 0 && control > sync && roles > control);
  const decision = read(RUNBOOK).split("3. **`bridge_rw`'s grants")[1].split("4. **")[0];
  assert.match(decision, /`sync-schema.sql`,\s+then `control-schema.sql`, then `roles.sql`/);
});


test("deferred completion keeps catalog, retries and post-CDC archive verification as explicit limits", () => {
  const text = read(RUNBOOK);
  assert.match(text, /Catalog validation remains a stop gate/);
  assert.match(text, /No blind retry after partial DDL success/);
  assert.match(text, /Archive verification after CDC is not a completion check/);
  assert.match(text, /not a replacement load report/);
  assert.match(text, /Its bridge connects as\s+`postgres`/);
  assert.match(text, /does not prove `bridge_rw` grants/);
  assert.match(text, /no\s+ownership preflight/);
  assert.match(text, /`CURRENT_USER`, not a hard-coded\s+role/);
});

test("the documented report-only check requires exact successful deferred tuple coverage", () => {
  const block = read(RUNBOOK).split("<!-- deferred-unique-coverage:start -->")[1]
    .split("<!-- deferred-unique-coverage:end -->")[0];
  const code = block.match(/<<'NODE'\n([\s\S]*?)\nNODE/)[1];
  const dir = mkdtempSync(join(tmpdir(), "d4p-report-coverage-"));
  const loadPath = join(dir, "load.json");
  const applyPath = join(dir, "apply.json");
  const row = (name, table = "identity.users") => ({
    kind: "unique", name, table, result: "PASS", reason: null, sqlstate: null,
  });
  const expected = [row("users__id"), row("offers__id", "catalog.offers")];
  const load = {
    version: 1, relation: "v1", result: "PASS", failure: null,
    constraints: expected.map((x) => ({ ...x, result: "SKIPPED", reason: "deferred-empty-oplog" })),
  };
  const apply = { version: 1, result: "PASS", failure: null, constraints: expected };
  const check = (a, l = load) => {
    writeFileSync(loadPath, JSON.stringify(l));
    writeFileSync(applyPath, JSON.stringify(a));
    return spawnSync(process.execPath, ["--input-type=module", "-", loadPath, applyPath], {
      input: code, encoding: "utf8", env: { PATH: process.env.PATH },
    });
  };
  try {
    const good = check(apply);
    assert.equal(good.status, 0, good.stderr);
    assert.equal(good.stdout.trim(), "coverage: COMPLETE expected=2 applied=2");
    const refusals = [
      { ...apply, constraints: [] },
      { ...apply, constraints: [expected[0]] },
      { ...apply, constraints: [...expected, row("extra")] },
      { ...apply, constraints: [expected[0], expected[0]] },
      { ...apply, constraints: [expected[0], row(expected[1].name, "identity.wrong_table")] },
      { ...apply, constraints: [{ ...expected[0], result: "SKIPPED" }, expected[1]] },
      { ...apply, constraints: [{ ...expected[0], sqlstate: "42501" }, expected[1]] },
      { ...apply, result: "FAIL", failure: { code: "constraint-failed" } },
    ];
    for (const invalid of refusals) {
      const got = check(invalid);
      assert.equal(got.status, 1);
      assert.equal(got.stdout, "");
      assert.equal(got.stderr.trim(), "coverage: STOP; reports need reconciliation");
    }
    assert.equal(check(apply, { ...load, constraints: [] }).status, 1);
    assert.equal(check(apply, { ...load, constraints: [...load.constraints, load.constraints[0]] }).status, 1);
    assert.equal(check(apply, { ...load, result: "FAIL" }).status, 1);
    writeFileSync(loadPath, "invalid-json");
    const malformed = spawnSync(process.execPath, ["--input-type=module", "-", loadPath, applyPath], {
      input: code, encoding: "utf8", env: { PATH: process.env.PATH },
    });
    assert.equal(malformed.status, 1);
    assert.equal(malformed.stderr.trim(), "coverage: STOP; reports need reconciliation");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("the one-time owner procedure stays founder-only and uses supported CLI flags", () => {
  const section = read(RUNBOOK).split("#### Proposed one-time founder current-owner procedure")[1]
    .split("Run this report-only check")[0];
  assert.match(section, /conditional on live checks/);
  assert.match(section, /actual current owner of every/);
  assert.match(section, /live and catalog checks remain pending/);
  assert.match(section, /never by copying an archive or a database\s+credential onto the Mac/);
  assert.match(section, /--check-args/);
  assert.match(section, /--expect-db test/);
  assert.match(section, /--target psql/);
  assert.match(section, /--load-report "\$LOAD_REPORT"/);
  assert.match(section, /--scope "\$LOAD_SCOPE"/);
  const cli = read(fileURLToPath(new URL("../../../apps/migration-loader/src/apply-uniques-command.ts", import.meta.url)));
  assert.match(cli, /if \(common.checkArgs\)/);
  assert.match(cli, /if \(step.kind !== "unique"\) continue/);
  assert.match(section, /Founder only, after every condition/);
});
