import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertSqlIdentifier,
  computePercentiles,
  evaluateSpeedLimits,
  extractPlanScanTypes,
  parseBenchmarkArgs,
  runSelfContainedBenchmark,
} from "./speed-benchmark.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const SCRIPT_PATH = path.join(HERE, "speed-benchmark.mjs");
const LIMITS_PATH = path.join(HERE, "speed-limits.json");

function scrubSensitiveOutput(text) {
  assert.equal(
    /mongodb(?:\+srv)?:\/\//i.test(text),
    false,
    "must not print Mongo URIs",
  );
  assert.equal(
    /postgres(?:ql)?:\/\//i.test(text),
    false,
    "must not print PG URIs",
  );
  assert.equal(text.includes("pgtest"), false, "must not print DB user");
}

describe("speed-benchmark (#6432)", () => {
  test("computePercentiles calculates sorted p50/p95/p99 and rejects empty input", () => {
    const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
    const stats = computePercentiles(samples);
    assert.equal(stats.count, 100);
    assert.equal(stats.minMs, 1);
    assert.equal(stats.maxMs, 100);
    assert.equal(stats.p50Ms, 50);
    assert.equal(stats.p95Ms, 95);
    assert.equal(stats.p99Ms, 99);

    assert.throws(() => computePercentiles([]), /empty/i);
    assert.throws(() => computePercentiles([1, Number.NaN]), /finite/i);
  });

  test("evaluateSpeedLimits fails when any route exceeds stored p50/p95/p99 limits and passes when within limits", () => {
    const limits = JSON.parse(readFileSync(LIMITS_PATH, "utf8"));
    const routeIds = Object.keys(limits.routes);
    assert.ok(routeIds.length >= 8, "expected at least 8 API route limits");

    const passingRoutes = routeIds.map((id) => ({
      id,
      mongo: { p50Ms: 1, p95Ms: 2, p99Ms: 3 },
      postgres: { p50Ms: 1, p95Ms: 2, p99Ms: 3 },
    }));
    const passVerdict = evaluateSpeedLimits(passingRoutes, limits);
    assert.equal(passVerdict.ok, true);
    assert.deepEqual(passVerdict.violations, []);

    const slowRouteId = routeIds[0];
    const limit = limits.routes[slowRouteId];
    const failingRoutes = passingRoutes.map((route) =>
      route.id === slowRouteId
        ? {
            ...route,
            postgres: {
              p50Ms: limit.p50Ms,
              p95Ms: limit.p95Ms + 10,
              p99Ms: limit.p99Ms,
            },
          }
        : route,
    );
    const failVerdict = evaluateSpeedLimits(failingRoutes, limits);
    assert.equal(failVerdict.ok, false);
    assert.equal(failVerdict.violations.length, 1);
    assert.deepEqual(failVerdict.violations[0], {
      routeId: slowRouteId,
      store: "postgres",
      metric: "p95Ms",
      measuredMs: limit.p95Ms + 10,
      limitMs: limit.p95Ms,
    });
  });

  test("parseBenchmarkArgs refuses URI/secret arguments and validates flags", () => {
    assert.throws(
      () => parseBenchmarkArgs(["--pg-uri=postgres://u:p@host/db"]),
      /UriArgument/i,
    );
    assert.throws(() => parseBenchmarkArgs(["--scale=huge"]), /InvalidScale/i);
    assert.deepEqual(
      parseBenchmarkArgs([
        "--self-contained",
        "--scale=smoke",
        "--iterations=15",
      ]),
      {
        dryRun: false,
        selfContained: true,
        scale: "smoke",
        iterations: 15,
        limitsPath: LIMITS_PATH,
        json: false,
      },
    );
  });

  test("assertSqlIdentifier validates SQL schema names and extractPlanScanTypes reads nested scan nodes", () => {
    assert.equal(assertSqlIdentifier("public"), "public");
    assert.equal(assertSqlIdentifier("speed_bench_1"), "speed_bench_1");
    assert.throws(() => assertSqlIdentifier("Public"), /InvalidSqlIdentifier/);
    assert.throws(
      () => assertSqlIdentifier("bad-name;drop"),
      /InvalidSqlIdentifier/,
    );

    const scans = extractPlanScanTypes({
      Plan: {
        "Node Type": "Limit",
        Plans: [
          {
            "Node Type": "Bitmap Heap Scan",
            "Relation Name": "conversions",
            Plans: [
              {
                "Node Type": "Bitmap Index Scan",
                "Index Name": "idx_conversions_user_created",
              },
            ],
          },
        ],
      },
    });
    assert.deepEqual(scans, [
      "Bitmap Heap Scan on conversions",
      "Bitmap Index Scan(idx_conversions_user_created)",
    ]);
  });

  test("--dry-run exits 0 with zero DB connections and zero sensitive output", () => {
    const res = spawnSync(process.execPath, [SCRIPT_PATH, "--dry-run"], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        POSTGRES_TEST_BIN: "/nonexistent-pg-bin-must-not-run",
        MONGO_TEST_CACHE_DIR: "/nonexistent-mongo-cache-must-not-run",
      },
      encoding: "utf8",
    });
    assert.equal(res.status, 0, res.stderr);
    scrubSensitiveOutput(res.stdout + res.stderr);
    assert.match(res.stdout, /dry-run/i);
    assert.match(res.stdout, /app_chrome_home_read/);
  });

  test(
    "--self-contained --scale=smoke runs against real local MongoDB 8.3.7 + PG 19.0 and stays inside limits",
    { timeout: 180_000 },
    async (t) => {
      const pgBin =
        process.env.POSTGRES_TEST_BIN ??
        path.join(process.env.HOME ?? "", ".cache/gogocash-pg19/pgsql/bin");
      const mongoCache =
        process.env.MONGO_TEST_CACHE_DIR ??
        path.join(REPO_ROOT, ".cache/mongodb");
      if (
        !existsSync(path.join(pgBin, "postgres")) ||
        !existsSync(mongoCache)
      ) {
        t.skip("local PG19 or MongoDB 8.3.7 cache missing");
        return;
      }

      const report = await runSelfContainedBenchmark({
        scale: "smoke",
        iterations: 15,
        env: {
          ...process.env,
          POSTGRES_TEST_BIN: pgBin,
          MONGO_TEST_CACHE_DIR: mongoCache,
        },
      });

      assert.equal(report.ok, true, JSON.stringify(report.violations));
      assert.equal(report.scale, "smoke");
      assert.equal(report.routes.length, 8);
      for (const route of report.routes) {
        assert.ok(route.mongo.p50Ms >= 0);
        assert.ok(route.postgres.p50Ms >= 0);
        assert.ok(
          Array.isArray(route.pgExplain.scanTypes) &&
            route.pgExplain.scanTypes.length > 0,
          `expected EXPLAIN scan types for ${route.id}`,
        );
      }
      scrubSensitiveOutput(report.markdown);
    },
  );

  test(
    "CLI exits non-zero when a route violates stored speed-limits",
    { timeout: 180_000 },
    (t) => {
      const pgBin =
        process.env.POSTGRES_TEST_BIN ??
        path.join(process.env.HOME ?? "", ".cache/gogocash-pg19/pgsql/bin");
      const mongoCache =
        process.env.MONGO_TEST_CACHE_DIR ??
        path.join(REPO_ROOT, ".cache/mongodb");
      if (
        !existsSync(path.join(pgBin, "postgres")) ||
        !existsSync(mongoCache)
      ) {
        t.skip("local PG19 or MongoDB 8.3.7 cache missing");
        return;
      }

      const tmpDir = mkdtempSync(
        path.join(os.tmpdir(), "gogocash-tight-limit-"),
      );
      try {
        const baseLimits = JSON.parse(readFileSync(LIMITS_PATH, "utf8"));
        baseLimits.routes.app_chrome_home_read = {
          label: "GET /app-chrome (home read)",
          p50Ms: 0.0001,
          p95Ms: 0.0001,
          p99Ms: 0.0001,
        };
        const tightPath = path.join(tmpDir, "tight-limits.json");
        writeFileSync(tightPath, JSON.stringify(baseLimits), "utf8");

        const res = spawnSync(
          process.execPath,
          [
            SCRIPT_PATH,
            "--self-contained",
            "--scale=smoke",
            "--iterations=5",
            `--limits=${tightPath}`,
          ],
          {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              POSTGRES_TEST_BIN: pgBin,
              MONGO_TEST_CACHE_DIR: mongoCache,
            },
            encoding: "utf8",
          },
        );
        assert.equal(res.status, 1, "expected non-zero exit on limit breach");
        assert.match(res.stdout, /FAIL/);
        scrubSensitiveOutput(res.stdout + res.stderr);
      } finally {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
