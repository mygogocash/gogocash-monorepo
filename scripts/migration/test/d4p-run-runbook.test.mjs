// The D4-P run runbook (#3014): Postgres 18, archive-meta in the loader
// image, deferred uniques, and the flip/rollback libraries from #3280.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const RUNBOOK = fileURLToPath(new URL("../../../docs/migration/d4p-run-runbook.md", import.meta.url));
const CHECKLIST = fileURLToPath(new URL("../../../docs/migration/d4p-preview-checklist.md", import.meta.url));
const INDEX = fileURLToPath(new URL("../../../docs/migration/README.md", import.meta.url));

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

test("the D4-P checklist counts 16 roles and compares privileges", () => {
  const text = read(CHECKLIST);
  assert.match(text, /\*\*16 roles\*\*/);
  assert.match(text, /erasure_orchestrator/);
  assert.match(text, /before any load/);
  assert.match(text, /roles, attributes, memberships \*\*and\*\* privileges/);
  assert.doesNotMatch(text, /creates 15 roles/);
  assert.doesNotMatch(text, /privileges are not compared/);
  assert.match(text, /35621f87297e1dd4/);
  assert.match(text, /Mongo G6 role-plan digest/);
});
