import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const postgresSpec = "src/sample/sample.port.contract.postgres.spec.ts";
const mongoSpec = "src/sample/sample.port.contract.mongo.spec.ts";
const e2eSpec = "test/sample.postgres.e2e-spec.ts";

function fixture(t) {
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
    "#!/bin/sh\nprintf 'postgres (PostgreSQL) 19.0\\n'\n",
    0o755,
  );
  create("bin/initdb");
  create(`apps/api/${postgresSpec}`);
  create(`apps/api/${mongoSpec}`);
  create(`apps/api/${e2eSpec}`);
  create("apps/api/src/daily-checkin/daily-checkin-claim.postgres.spec.ts");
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
  const testResults = specs.map(spec => {
    const assertions = [{ status: "passed", fullName: "ran test" }];
    if (scenario === "skipped-file") assertions[0].status = "pending";
    if (scenario === "skipped-test") {
      assertions.push({ status: "pending", fullName: "skipped assertion" });
    }
    return {
      name: path.resolve("apps/api", spec),
      status: "passed",
      assertionResults: assertions,
    };
  });
  fs.writeFileSync(
    output.slice("--outputFile=".length),
    JSON.stringify({ testResults: scenario === "omitted-file" ? [] : testResults }),
  );
}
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
  assert.ok(output.includes(JSON.stringify([postgresSpec])), output);
  assert.ok(output.includes(`["run","test:e2e"] ["${e2eSpec}"]`), output);
  assert.doesNotMatch(output, /contract\.mongo|daily-checkin-claim\.postgres/);
});

test("dispatches explicit spec paths once to their Jest setup", (t) => {
  const { status, output } = fixture(t)([mongoSpec, e2eSpec, mongoSpec]);
  assert.equal(status, 0, output);
  assert.ok(output.includes(`["test"] ["${mongoSpec}"]`), output);
  assert.ok(output.includes(`["run","test:e2e"] ["${e2eSpec}"]`), output);
  assert.ok(!output.includes(postgresSpec), output);
});

test("rejects flags and nonexistent paths before launching Jest", (t) => {
  const run = fixture(t);
  for (const argument of [
    "--passWithNoTests",
    "src/sample/missing.postgres.spec.ts",
  ]) {
    const { status, output } = run([argument]);
    assert.equal(status, 1, output);
    assert.match(output, /refused:/);
    assert.doesNotMatch(output, /\["test"\]/);
  }
});

for (const [scenario, expected] of [
  ["skipped-file", /sample\.port\.contract\.postgres\.spec\.ts.*ran no test/],
  [
    "skipped-test",
    /sample\.port\.contract\.postgres\.spec\.ts.*skipped assertion/,
  ],
  ["omitted-file", /sample\.port\.contract\.postgres\.spec\.ts.*did not run/],
  ["no-report", /Jest report could not be read/],
]) {
  test(`fails on a zero-exit Jest run with ${scenario}`, (t) => {
    const { status, output } = fixture(t)([postgresSpec], scenario);
    assert.equal(status, 1, output);
    assert.match(output, expected);
  });
}
