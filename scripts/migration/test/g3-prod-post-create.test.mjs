// Founder-only G3 post-create helper. Never connects: every test stubs psql
// and roles:diff. Live gogocash-prod is out of scope.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  C2_EXPECTED,
  C6_NAMES,
  main,
  parseArgs,
  redact,
  resolveConninfo,
} from "../g3-prod-post-create.mjs";

const RUNBOOK = fileURLToPath(
  new URL("../../../docs/migration/gogocash-prod-post-create.md", import.meta.url),
);
const CHECKLIST = fileURLToPath(
  new URL("../../../docs/migration/g3-checklist.md", import.meta.url),
);
const CONN = "host=example port=5432 dbname=app user=postgres sslmode=verify-full";

function collect(argv, env, run) {
  const stdout = [];
  const stderr = [];
  const status = main(argv, {
    out: (line) => stdout.push(line),
    err: (line) => stderr.push(line),
    env,
    run,
  });
  return { status, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

test("parseArgs > unknown step is usage", () => {
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs(["drop-all"]), /usage/);
  assert.deepEqual(parseArgs(["checks", "--include-c6b"]), {
    step: "checks",
    includeC6b: true,
    outPath: null,
  });
});

test("resolveConninfo > refuses a missing URL, a weak sslmode, and TLS skip", () => {
  assert.throws(() => resolveConninfo({}), /DATABASE_URL or PGCONN/);
  assert.throws(
    () => resolveConninfo({ DATABASE_URL: "postgres://x/db?sslmode=require" }),
    /sslmode=verify-full/,
  );
  assert.throws(
    () =>
      resolveConninfo({
        DATABASE_URL: "postgres://x/db?sslmode=verify-full",
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      }),
    /NODE_TLS_REJECT_UNAUTHORIZED/,
  );
  assert.equal(
    resolveConninfo({ PGCONN: CONN }),
    CONN,
  );
});

test("redact > strips URLs and host= from captured text", () => {
  const text = redact(
    "psql postgres://user:secret@db.example.com:5432/app host=db.example.com ok",
  );
  assert.doesNotMatch(text, /secret/);
  assert.doesNotMatch(text, /db\.example/);
  assert.match(text, /\[redacted-url\]/);
  assert.match(text, /host=\[redacted\]/);
});

test("checks > C1–C9 in order; C3 expected FAIL is PASS; C6b SKIPPED; no roles.sql", () => {
  const seen = [];
  const run = (argv) => {
    seen.push(argv.join(" "));
    if (argv[0] === "psql" && argv.includes("SHOW server_version;")) {
      return { status: 0, stdout: "18.6 (PlanetScale)\n", stderr: "" };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("rolsuper")) {
      return { status: 0, stdout: `${C2_EXPECTED}\n`, stderr: "" };
    }
    if (argv[0] === "npm" && argv.includes("--print-query")) {
      return { status: 0, stdout: "SELECT 1;\n", stderr: "" };
    }
    if (argv[0] === "psql" && argv.includes("-f") && argv.some((a) => a.endsWith("g3-pre-roles.sql"))) {
      return { status: 0, stdout: '{"roles":[]}\n', stderr: "" };
    }
    if (argv[0] === "npm" && argv.includes("--json")) {
      return {
        status: 1,
        stdout: JSON.stringify({
          result: "FAIL",
          missing_roles: ["etl_loader", "verify_ro"],
          extra_roles: ["pscale_superuser"],
          extra_memberships: [{ role: "pg_monitor", member: "pscale_superuser" }],
          allowlisted_roles: [
            { name: "postgres", source: "postgresql", status: "verified" },
            {
              name: "pg_signal_autovacuum_worker",
              source: "postgresql",
              status: "verified",
            },
          ],
        }),
        stderr: "",
      };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("pgextwlist")) {
      return {
        status: 0,
        stdout: " pgextwlist\n pginsights\n pg_pscale_utils\n pg_strict\n",
        stderr: "",
      };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("pg_available_extensions")) {
      return {
        status: 0,
        stdout: [
          " citext              | 1.8             |",
          " pg_stat_statements  | 1.12            |",
          " pg_trgm             | 1.6             |",
          " pgcrypto            | 1.4             |",
          " unaccent            | 1.1             |",
          " uuid-ossp           | 1.1             |",
        ].join("\n"),
        stderr: "",
      };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("'unaccent'")) {
      return { status: 0, stdout: "citext\npg_trgm\npgcrypto\nunaccent\nuuid-ossp\n", stderr: "" };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("pg_strict.%")) {
      return {
        status: 0,
        stdout:
          " pg_strict.require_where_on_delete\n pg_strict.require_where_on_update\n",
        stderr: "",
      };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("datcollate")) {
      return { status: 0, stdout: " C | C | libc\n icu_validation_level \n warning\n", stderr: "" };
    }
    if (argv[0] === "psql" && String(argv.at(-1)).includes("data_checksums")) {
      return { status: 0, stdout: "18.6\non\nPostgreSQL 18.6\n", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: `unexpected ${argv.join(" ")}` };
  };
  const result = collect(["checks"], { PGCONN: CONN }, run);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  for (const id of ["C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9"]) {
    assert.match(result.stdout, new RegExp(`^${id} PASS$`, "m"), result.stdout);
  }
  assert.match(result.stdout, /^C6b SKIPPED$/m);
  assert.match(result.stdout, /pscale_superuser/);
  assert.doesNotMatch(result.stdout, /packages\/db\/roles\/roles\.sql/);
  assert.equal(
    seen.some((cmd) => cmd.includes("packages/db/roles/roles.sql")),
    false,
  );
  assert.equal(
    seen.some((cmd) => cmd.includes("CREATE EXTENSION")),
    false,
  );
  assert.doesNotMatch(result.stdout, /example/);
});

test("checks > C1 FAIL when the point release is not 18.6", () => {
  const run = (argv) => {
    if (argv[0] === "psql") return { status: 0, stdout: "17.5\n", stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  const result = collect(["checks"], { DATABASE_URL: "postgres://x/db?sslmode=verify-full" }, run);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^C1 FAIL$/m);
  assert.doesNotMatch(result.stdout + result.stderr, /postgres:\/\//);
});

test("c6 writes CREATE EXTENSION for the trusted set only", () => {
  let sql = "";
  const run = (argv) => {
    if (argv[0] === "psql") {
      sql = argv.at(-1);
      return { status: 0, stdout: "CREATE EXTENSION\n", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: "no" };
  };
  const result = collect(["c6"], { PGCONN: CONN }, run);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /^C6 PASS$/m);
  for (const name of C6_NAMES) {
    assert.match(sql, new RegExp(name.replace("-", "\\-")));
  }
  assert.doesNotMatch(sql, /pg_stat_statements/);
});

test("apply-roles is a separate step and roles-diff is not implied", () => {
  const seen = [];
  const run = (argv) => {
    seen.push(argv.join(" "));
    return { status: 0, stdout: "CREATE ROLE\n", stderr: "" };
  };
  const result = collect(["apply-roles"], { PGCONN: CONN }, run);
  assert.equal(result.status, 0, result.stdout);
  assert.match(result.stdout, /^apply-roles PASS$/m);
  assert.ok(seen.some((cmd) => cmd.includes("packages/db/roles/roles.sql")));
  assert.equal(seen.some((cmd) => cmd.includes("roles:diff")), false);
});

test("checks refuses to run without a local URL", () => {
  const result = collect(["checks"], {}, () => ({ status: 0, stdout: "", stderr: "" }));
  assert.equal(result.status, 2);
  assert.match(result.stderr, /DATABASE_URL or PGCONN/);
});

test("--out writes a mode-restricted capture without the URL", () => {
  const dir = mkdtempSync(join(tmpdir(), "g3-out-"));
  const path = join(dir, "c1-c9.txt");
  try {
    const run = (argv) => {
      if (argv[0] === "psql" && argv.includes("SHOW server_version;")) {
        return { status: 0, stdout: "18.6\n", stderr: "" };
      }
      return { status: 0, stdout: "ok\n", stderr: "" };
    };
    main(["checks", "--out", path], {
      out: () => {},
      err: () => {},
      env: { DATABASE_URL: "postgres://user:s3cret@hidden.example/db?sslmode=verify-full" },
      run,
    });
    const text = readFileSync(path, "utf8");
    assert.doesNotMatch(text, /s3cret/);
    assert.doesNotMatch(text, /hidden\.example/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the runbook is founder copy-paste in 4b order and does not sign the ledger", () => {
  const text = readFileSync(RUNBOOK, "utf8");
  const checklist = readFileSync(CHECKLIST, "utf8");
  assert.match(text, /g3-prod-post-create\.mjs checks/);
  assert.match(text, /g3-prod-post-create\.mjs c6\b/);
  assert.match(text, /pg_stat_statements/);
  assert.match(text, /g3-prod-post-create\.mjs c6b/);
  assert.match(text, /g3-prod-post-create\.mjs apply-roles/);
  assert.match(text, /g3-prod-post-create\.mjs roles-diff/);
  assert.match(text, /revoke|rotate/i);
  assert.match(text, /C3/);
  assert.match(text, /expected to FAIL/);
  assert.match(text, /Do not run `ssh-keygen -Y sign`/);
  assert.match(checklist, /gogocash-prod-post-create\.md/);
  assert.match(text, /planetscale-gogocash-prod-main-hg1x/);
  assert.match(text, /f05ce9ae15dc48da9c318a000f88beac/);
  assert.match(text, /no longer unfinished/);
  assert.match(text, /Do not add a Worker wrangler binding before cutover/);
  assert.match(text, /least-privilege app role/);
  assert.match(checklist, /G3\/#3024 is postponed/);
  assert.doesNotMatch(text, /Hyperdrive is out of scope/);
});
