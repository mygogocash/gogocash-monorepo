import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const postgresSpec = "src/sample/sample.port.contract.postgres.spec.ts";
const cleanSpec = "src/sample/clean.spec.ts";
const mongoSpec = "src/sample/sample.port.contract.mongo.spec.ts";
const e2eSpec = "test/sample.postgres.e2e-spec.ts";
const legacySpecs = [
  "src/app-chrome/app-chrome.postgres.prisma.spec.ts",
  "src/data-access/postgres/postgres-pool.spec.ts",
  "src/data-access/postgres/transaction.postgres.adapter.spec.ts",
];
const dualStoreSpecs = [
  "src/admin/discover/discover.recorded.postgres.spec.ts",
  "src/admin/search/search-terms.recorded.postgres.spec.ts",
  "src/admin/tracking-test-orders/tracking-test-orders.recorded.postgres.spec.ts",
  "src/app-chrome/app-chrome.recorded.postgres.spec.ts",
  "src/app-open-popup/app-open-popup.recorded.postgres.spec.ts",
  "src/daily-checkin/daily-checkin-claim.mutants.postgres.spec.ts",
  "src/daily-checkin/daily-checkin-claim.postgres.spec.ts",
  "src/home-layout/home-layout.recorded.postgres.spec.ts",
  "src/ops-alert/ops-alert-delivery.recorded.postgres.spec.ts",
  "src/ops-alert/partner-order-notice.recorded.postgres.spec.ts",
  "src/ops-alert/scheduler-health.recorded.postgres.spec.ts",
  "src/ops-alert/shop-orders-watch-runs.recorded.postgres.spec.ts",
  "src/ops-alert/untagged-order-alert-settings.recorded.postgres.spec.ts",
];
// Real Postgres specs in the same folders as the dual-store ones, so that an
// exclusion by folder instead of by file fails the discovery test.
const siblingPostgresSpecs = [
  "src/admin/discover/discover-section.port.contract.postgres.spec.ts",
  "src/admin/search/search-terms.port.contract.postgres.spec.ts",
  "src/admin/tracking-test-orders/tracking-test-orders.port.contract.postgres.spec.ts",
  "src/app-chrome/app-chrome.port.contract.postgres.spec.ts",
  "src/app-open-popup/app-open-popup.port.contract.postgres.spec.ts",
  "src/daily-checkin/daily-checkin.port.contract.postgres.spec.ts",
  "src/home-layout/home-layout.port.contract.postgres.spec.ts",
  "src/ops-alert/ops-alert-delivery.port.contract.postgres.spec.ts",
  "src/ops-alert/partner-order-notice.port.contract.postgres.spec.ts",
  "src/ops-alert/scheduler-health.port.contract.postgres.spec.ts",
  "src/ops-alert/shop-orders-watch-runs.port.contract.postgres.spec.ts",
  "src/ops-alert/untagged-order-alert-settings.port.contract.postgres.spec.ts",
];
// Names a widened suffix would take: no dot before "postgres", and an e2e
// spec that is not a Postgres one.
const nearMissSpecs = [
  "src/test-support/local-postgres.spec.ts",
  "test/sample.e2e-spec.ts",
];
const missingMessage = (specs) =>
  `[test:pg] required Postgres spec missing: ${specs.join(", ")}. Restore it or update the legacy spec list when moving it.\n`;

function fixture(
  t,
  {
    missingLegacySpecs = [],
    directoryLegacySpec,
    extraFiles = [],
    postgresMajor = 19,
    env = {},
  } = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "gogocash-pg-runner-spec-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  function create(file, content = "", mode) {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, { mode });
  }

  mkdirSync(path.join(root, "scripts"));
  for (const name of ["postgres-test.mjs", "api-jest-specs.mjs"]) {
    copyFileSync(
      new URL(name, import.meta.url),
      path.join(root, "scripts", name),
    );
  }
  create(
    "bin/postgres",
    `#!/bin/sh\nprintf 'postgres (PostgreSQL) ${postgresMajor}.0\\n'\n`,
    0o755,
  );
  create("bin/initdb");
  create(`apps/api/${postgresSpec}`);
  create(`apps/api/${cleanSpec}`);
  create(`apps/api/${mongoSpec}`);
  create(`apps/api/${e2eSpec}`);
  for (const spec of legacySpecs) {
    if (missingLegacySpecs.includes(spec)) continue;
    if (spec === directoryLegacySpec) {
      mkdirSync(path.join(root, "apps/api", spec), { recursive: true });
    } else {
      create(`apps/api/${spec}`);
    }
  }
  for (const spec of [
    ...dualStoreSpecs,
    ...siblingPostgresSpecs,
    ...nearMissSpecs,
    ...extraFiles,
  ]) {
    create(`apps/api/${spec}`);
  }
  create(
    "bin/npm",
    `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const specs = args.slice(args.indexOf("--runTestsByPath") + 1);
console.log(JSON.stringify(args.slice(0, args.indexOf("-w"))), JSON.stringify(specs));
const output = args.find(arg => arg.startsWith("--outputFile="));
const scenario = process.env.PG_RUNNER_SPEC_SCENARIO;
if (output && scenario !== "no-report") {
  const testResults = specs.filter((_, index) => scenario !== "omitted-file" || index !== 0).map((spec, index) => {
    const failedBeforeTests = index === 0 && scenario === "failed-file";
    const assertions = failedBeforeTests ? [] : [{ status: "passed", fullName: "ran test" }];
    if (index === 0 && scenario === "skipped-file") assertions[0].status = "pending";
    if (index === 0 && scenario === "skipped-test") {
      assertions.push({ status: "pending", fullName: "skipped assertion" });
    }
    return {
      name: path.resolve("apps/api", spec),
      status: failedBeforeTests ? "failed" : "passed",
      assertionResults: assertions,
    };
  });
  fs.writeFileSync(
    output.slice("--outputFile=".length),
    scenario === "truncated-report" ? '{"testResults": [' : JSON.stringify({ testResults }),
  );
}
if (scenario === "nonzero-exit") process.exitCode = 1;
`,
    0o755,
  );

  return (args = [], scenario = "passing") => {
    const result = spawnSync(
      process.execPath,
      ["scripts/postgres-test.mjs", ...args],
      {
        cwd: root,
        encoding: "utf8",
        env: {
          PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}`,
          POSTGRES_TEST_BIN: path.join(root, "bin"),
          PG_RUNNER_SPEC_SCENARIO: scenario,
          ...env,
        },
      },
    );
    assert.ifError(result.error);
    return { status: result.status, output: result.stdout + result.stderr };
  };
}

test("discovers Postgres unit and E2E specs while leaving dual-store specs to test:mongo", (t) => {
  const { status, output } = fixture(t)();
  assert.equal(status, 0, output);
  const unitSpecs = [
    ...legacySpecs,
    postgresSpec,
    ...siblingPostgresSpecs,
  ].sort();
  assert.ok(output.includes(`["test"] ${JSON.stringify(unitSpecs)}`), output);
  assert.ok(output.includes(`["run","test:e2e"] ["${e2eSpec}"]`), output);
  assert.doesNotMatch(output, /contract\.mongo/);
  for (const spec of [...dualStoreSpecs, ...nearMissSpecs]) {
    assert.ok(!output.includes(spec), spec);
  }
});

for (const spec of legacySpecs) {
  for (const [condition, options] of [
    ["disappears", { missingLegacySpecs: [spec] }],
    ["is a directory", { directoryLegacySpec: spec }],
  ]) {
    test(`fails before launching Jest when ${spec} ${condition}`, (t) => {
      const { status, output } = fixture(t, options)();
      assert.equal(status, 1, output);
      assert.ok(output.includes(missingMessage([spec])), output);
      assert.doesNotMatch(output, /\["test"\]|\["run","test:e2e"\]/);
    });
  }
}

test("names every missing original Postgres spec, in list order", (t) => {
  const missing = [legacySpecs[0], legacySpecs[2]];
  const { status, output } = fixture(t, {
    missingLegacySpecs: [legacySpecs[2], legacySpecs[0]],
  })();
  assert.equal(status, 1, output);
  assert.ok(output.includes(missingMessage(missing)), output);
  assert.doesNotMatch(output, /\["test"\]|\["run","test:e2e"\]/);
});

test("refuses the legacy PG18_BIN variable even when the current binaries are configured", (t) => {
  const run = fixture(t, { env: { PG18_BIN: "/unused" } });
  const { status, output } = run([postgresSpec]);
  assert.equal(status, 1, output);
  assert.match(output, /PG18_BIN is set.*unset PG18_BIN/);
  assert.doesNotMatch(output, /\["test"\]/);
});

test("refuses a Postgres binary with the wrong major version", (t) => {
  const run = fixture(t, { postgresMajor: 18 });
  const { status, output } = run([postgresSpec]);
  assert.equal(status, 1, output);
  assert.match(output, /holds PostgreSQL 18, not version 19/);
  assert.doesNotMatch(output, /\["test"\]/);
});

test("dispatches explicit spec paths once to their Jest setup", (t) => {
  const { status, output } = fixture(t)([mongoSpec, e2eSpec, mongoSpec]);
  assert.equal(status, 0, output);
  assert.ok(output.includes(`["test"] ["${mongoSpec}"]`), output);
  assert.ok(output.includes(`["run","test:e2e"] ["${e2eSpec}"]`), output);
  assert.ok(!output.includes(postgresSpec), output);
});

test("rejects flags, nonexistent paths and node_modules specs before launching Jest", (t) => {
  const nodeModulesSpec = "src/node_modules/pkg/sample.postgres.spec.ts";
  const run = fixture(t, { extraFiles: [nodeModulesSpec] });
  for (const [argument, reason] of [
    [
      "--passWithNoTests",
      /refused: --passWithNoTests: the runner takes spec file paths only/,
    ],
    [
      "src/sample/missing.postgres.spec.ts",
      /refused: src\/sample\/missing\.postgres\.spec\.ts: no such file/,
    ],
    [
      nodeModulesSpec,
      /refused: src\/node_modules\/pkg\/sample\.postgres\.spec\.ts is under a node_modules folder/,
    ],
  ]) {
    const { status, output } = run([argument]);
    assert.equal(status, 1, output);
    assert.match(output, reason);
    assert.doesNotMatch(output, /\["test"\]/);
  }
});

for (const [scenario, expected] of [
  [
    "failed-file",
    /sample\.port\.contract\.postgres\.spec\.ts.*failed before any test ran/,
  ],
  ["skipped-file", /sample\.port\.contract\.postgres\.spec\.ts.*ran no test/],
  [
    "skipped-test",
    /sample\.port\.contract\.postgres\.spec\.ts.*skipped assertion/,
  ],
  ["omitted-file", /sample\.port\.contract\.postgres\.spec\.ts.*did not run/],
  ["no-report", /Jest report could not be read/],
  ["truncated-report", /Jest report could not be read/],
]) {
  test(`fails on a zero-exit Jest run with ${scenario}`, (t) => {
    const { status, output } = fixture(t)([postgresSpec, cleanSpec], scenario);
    assert.equal(status, 1, output);
    assert.match(output, expected);
    assert.doesNotMatch(output, /FAIL: src\/sample\/clean\.spec\.ts/);
    assert.doesNotMatch(output, /\["run","test:e2e"\]/);
  });
}

test("preserves a failed Jest exit with a complete passing report", (t) => {
  const { status, output } = fixture(t)([e2eSpec], "nonzero-exit");
  assert.equal(status, 1, output);
  assert.match(output, /1 passed across 1 spec files/);
  assert.doesNotMatch(output, /\["test"\]/);
});

test("copies Jest JSON reports to POSTGRES_TEST_REPORT_DIR when set and refuses invalid dirs", (t) => {
  const keepDir = mkdtempSync(path.join(tmpdir(), "gogocash-pg-keep-"));
  t.after(() => rmSync(keepDir, { recursive: true, force: true }));

  const { status, output } = fixture(t, {
    env: { POSTGRES_TEST_REPORT_DIR: keepDir },
  })([postgresSpec]);
  assert.equal(status, 0, output);
  const copied = path.join(keepDir, "jest-report.json");
  assert.equal(existsSync(copied), true);
  assert.ok(
    Array.isArray(JSON.parse(readFileSync(copied, "utf8")).testResults),
  );

  const bad = fixture(t, {
    env: { POSTGRES_TEST_REPORT_DIR: "relative/dir" },
  })([postgresSpec]);
  assert.equal(bad.status, 1);
  assert.match(bad.output, /give an absolute path/);
});
