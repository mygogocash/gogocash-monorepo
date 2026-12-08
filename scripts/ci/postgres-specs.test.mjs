import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  buildPostgresPlan,
  findPostgresSpecs,
  main,
} from "./postgres-specs.mjs";

test("findPostgresSpecs discovers *.postgres.spec.ts, legacy specs, and *.postgres.e2e-spec.ts while excluding dual-store specs", () => {
  const root = mkdtempSync(path.join(tmpdir(), "pg-specs-find-"));
  try {
    const apiDir = path.join(root, "apps", "api");
    mkdirSync(path.join(apiDir, "src", "app-chrome"), { recursive: true });
    mkdirSync(path.join(apiDir, "src", "data-access", "postgres"), {
      recursive: true,
    });
    mkdirSync(path.join(apiDir, "src", "offer"), { recursive: true });
    mkdirSync(path.join(apiDir, "test"), { recursive: true });

    writeFileSync(
      path.join(
        apiDir,
        "src",
        "app-chrome",
        "app-chrome.postgres.prisma.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(
        apiDir,
        "src",
        "data-access",
        "postgres",
        "postgres-pool.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(
        apiDir,
        "src",
        "data-access",
        "postgres",
        "transaction.postgres.adapter.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(apiDir, "src", "offer", "offer.postgres.spec.ts"),
      "test('ok', () => {});\n",
    );
    // Dual-store spec must be excluded from test:pg discovery
    writeFileSync(
      path.join(
        apiDir,
        "src",
        "app-chrome",
        "app-chrome.recorded.postgres.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(apiDir, "test", "health.postgres.e2e-spec.ts"),
      "test('ok', () => {});\n",
    );

    const found = findPostgresSpecs(apiDir);
    assert.deepEqual(found, [
      "src/app-chrome/app-chrome.postgres.prisma.spec.ts",
      "src/data-access/postgres/postgres-pool.spec.ts",
      "src/data-access/postgres/transaction.postgres.adapter.spec.ts",
      "src/offer/offer.postgres.spec.ts",
      "test/health.postgres.e2e-spec.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildPostgresPlan selects affected specs and shards them deterministically", () => {
  const root = mkdtempSync(path.join(tmpdir(), "pg-specs-plan-"));
  try {
    const apiDir = path.join(root, "apps", "api");
    mkdirSync(path.join(apiDir, "src", "app-chrome"), { recursive: true });
    mkdirSync(path.join(apiDir, "src", "data-access", "postgres"), {
      recursive: true,
    });
    mkdirSync(path.join(apiDir, "src", "offer"), { recursive: true });
    mkdirSync(path.join(apiDir, "src", "user"), { recursive: true });
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "root", workspaces: ["apps/*", "packages/*"] }),
    );
    writeFileSync(
      path.join(apiDir, "package.json"),
      JSON.stringify({ name: "gogocash-api", jest: {} }),
    );
    writeFileSync(
      path.join(
        apiDir,
        "src",
        "app-chrome",
        "app-chrome.postgres.prisma.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(
        apiDir,
        "src",
        "data-access",
        "postgres",
        "postgres-pool.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(
        apiDir,
        "src",
        "data-access",
        "postgres",
        "transaction.postgres.adapter.spec.ts",
      ),
      "test('ok', () => {});\n",
    );
    writeFileSync(
      path.join(apiDir, "src", "offer", "offer.module.ts"),
      "export class OfferModule {}\n",
    );
    writeFileSync(
      path.join(apiDir, "src", "offer", "offer.service.ts"),
      "export class OfferService {}\n",
    );
    writeFileSync(
      path.join(apiDir, "src", "offer", "offer.postgres.spec.ts"),
      "import './offer.service';\ntest('ok', () => {});\n",
    );
    writeFileSync(
      path.join(apiDir, "src", "user", "user.module.ts"),
      "export class UserModule {}\n",
    );
    writeFileSync(
      path.join(apiDir, "src", "user", "user.postgres.spec.ts"),
      "test('ok', () => {});\n",
    );

    const affected = buildPostgresPlan({
      apiDir,
      repoRoot: root,
      mode: "affected",
      shards: 2,
      changed: {
        mergeBase: "abc",
        files: ["apps/api/src/offer/offer.service.ts"],
      },
    });
    assert.deepEqual(
      affected.selected.map((s) => s.spec),
      ["src/offer/offer.postgres.spec.ts"],
    );
    assert.equal(affected.shards.length, 1);

    const full = buildPostgresPlan({
      apiDir,
      repoRoot: root,
      mode: "full",
      shards: 2,
      changed: { mergeBase: "", files: [] },
    });
    assert.equal(full.selected.length, 5);
    assert.equal(full.shards.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("main summary joins shard reports and exits 1 on failed shard", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pg-specs-summary-"));
  try {
    writeFileSync(
      path.join(dir, "postgres-specs-shard-1.json"),
      JSON.stringify({
        shard: 1,
        total: 1,
        outcome: "success",
        durationSeconds: 5,
        runner: "depot-ubuntu-24.04-8",
        suites: [
          {
            suite: "src/offer/offer.postgres.spec.ts",
            passed: 2,
            failed: 0,
            skipped: 0,
            durationMs: 1000,
            status: "passed",
          },
        ],
        missing: [],
        problems: [],
      }),
    );
    const outFile = path.join(dir, "summary.json");
    const code = main(
      [
        "summary",
        "--dir",
        dir,
        "--shards",
        "1",
        "--started-at",
        "100",
        "--plan-result",
        "success",
        "--out",
        outFile,
      ],
      { now: () => 110 },
    );
    assert.equal(code, 0);

    writeFileSync(
      path.join(dir, "postgres-specs-shard-1.json"),
      JSON.stringify({
        shard: 1,
        total: 1,
        outcome: "failure",
        durationSeconds: 5,
        runner: "depot-ubuntu-24.04-8",
        suites: [
          {
            suite: "src/offer/offer.postgres.spec.ts",
            passed: 1,
            failed: 1,
            skipped: 0,
            durationMs: 1000,
            status: "failed",
          },
        ],
        missing: [],
        problems: [],
      }),
    );
    const failCode = main(
      [
        "summary",
        "--dir",
        dir,
        "--shards",
        "1",
        "--started-at",
        "100",
        "--plan-result",
        "success",
        "--out",
        outFile,
      ],
      { now: () => 110 },
    );
    assert.equal(failCode, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
