import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import {
  bridgeWritableColumns,
  extractBridgeRwGrantSql,
  generateBridgeRwGrantSql,
  parseTableColumns,
} from "../src/roles/bridge-rw-grants.ts";

const ROOT = resolve(import.meta.dirname, "..");
const FIXTURE = resolve(
  ROOT,
  "../../apps/sync-bridge/test/support/bridge-rw-grants.sql",
);

describe("bridge_rw grant generator", () => {
  const sql = generateBridgeRwGrantSql();
  const fixture = readFileSync(FIXTURE, "utf8");
  const identity = readFileSync(join(ROOT, "ddl/draft/identity.sql"), "utf8");
  const money = readFileSync(join(ROOT, "ddl/draft/money_core.sql"), "utf8");

  it("matches the block embedded in roles.sql", () => {
    const embedded = extractBridgeRwGrantSql(
      readFileSync(join(ROOT, "roles/roles.sql"), "utf8"),
    );
    expect(embedded).toBe(sql);
  });

  it("takes column lists from the draft tables, including codec cells", () => {
    const siwe = parseTableColumns(identity, "identity", "siwenonces");
    expect(siwe).toContain("_extra_bson");
    expect(siwe).toContain("_migrated_at");
    expect(bridgeWritableColumns(identity, "identity", "siwenonces")).toEqual(
      siwe.filter((name) => name !== "_migrated_at" && name !== "_row_hash"),
    );

    const parent = parseTableColumns(money, "money_core", "usermycashbacks");
    expect(parent).toContain("creditScoreType_neg_zero");
    expect(parent).toContain("rating_neg_zero");
    expect(parent).toContain("_extra_bson");

    const child = parseTableColumns(
      money,
      "money_core",
      "usermycashbacks__balance",
    );
    expect(child).toContain("amount_neg_zero");
    expect(child).toContain("_extra_bson");
    expect(child).not.toContain("_image_source");
  });

  it("follows the fixture privilege shape", () => {
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON raw.docs");
    expect(sql).toContain("GRANT SELECT, INSERT, UPDATE ON sync.checkpoint");
    expect(sql).toContain("GRANT SELECT, INSERT ON sync.checkpoint_history");
    expect(sql).toContain("GRANT INSERT ON sync.delete_log");
    expect(sql).toContain("GRANT INSERT ON sync.image_rebuilds");
    expect(sql).toContain("GRANT SELECT, INSERT ON sync.unmapped_events");
    expect(sql).toContain(
      "GRANT SELECT, INSERT, UPDATE ON sync.stream_counts",
    );
    expect(sql).toContain(
      "GRANT SELECT, INSERT, UPDATE ON sync.money_conversion_anomalies",
    );
    expect(sql).toContain("GRANT SELECT (parent_id), INSERT (");
    expect(sql).not.toMatch(
      /GRANT UPDATE[^;]*ON money_core\.usermycashbacks__balance/,
    );
    expect(fixture).toContain("_extra_bson");
    expect(sql).toContain("_extra_bson");
  });

  it("existence-guards table, sequence and function grants", () => {
    expect(sql).toContain("to_regclass('raw.docs')");
    expect(sql).toContain("to_regclass('sync.checkpoint_history_seq_seq')");
    expect(sql).toContain(
      "to_regprocedure('pg_catalog.pg_current_wal_insert_lsn()')",
    );
    expect(sql).toContain("WHEN insufficient_privilege THEN");
  });
});
