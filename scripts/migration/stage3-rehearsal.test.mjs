import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyCoreMigrations,
  buildRehearsalFixtures,
  createFixtureMongoClient,
  findPg19BinDir,
  main,
  parseRehearsalArgs,
  runRehearsal,
  runReverseRehearsal,
  startThrowawayPg19,
  validateEnvSafety,
} from "./stage3-rehearsal.mjs";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const REHEARSAL_SCRIPT = path.join(
  REPO_ROOT,
  "scripts/migration/stage3-rehearsal.mjs",
);

function makeIo() {
  let out = "";
  let err = "";
  return {
    stdout: {
      write(chunk) {
        out += String(chunk);
        return true;
      },
    },
    stderr: {
      write(chunk) {
        err += String(chunk);
        return true;
      },
    },
    getOut: () => out,
    getErr: () => err,
  };
}

async function withTcpSpy(fn) {
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  try {
    return await fn(addr.port, () => connections);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("CLI arg parser rejects any URI or URI env flag passed on argv without leaking it", () => {
  const secretPg =
    "postgres://admin:super_secret_pw@db.example.com:5432/gogocash";
  const secretMongo =
    "mongodb+srv://user:mongo_secret_pw@cluster.example.net/gogocash";

  for (const badArg of [
    secretPg,
    secretMongo,
    "--copy-mongo-uri=foo",
    "--copy-pg-uri=foo",
    "--freeze-mongo-uri=foo",
    "--mongo-uri",
    "--pg-uri",
    "--uri=anything",
    `COPY_MONGO_URI=${secretMongo}`,
    `COPY_PG_URI=${secretPg}`,
  ]) {
    let caught = null;
    try {
      parseRehearsalArgs(["--dry-run", badArg]);
    } catch (err) {
      caught = err;
    }
    assert.ok(caught, `Expected UriArgument for ${badArg}`);
    assert.equal(caught.codeName, "UriArgument");
    assert.doesNotMatch(
      String(caught.message),
      /super_secret_pw|mongo_secret_pw/,
    );
  }
});

test("CLI arg parser rejects invalid batch sizes, schema names, and unknown flags", () => {
  assert.throws(() => parseRehearsalArgs(["--batch-size=0"]), /BadBatchSize/);
  assert.throws(
    () => parseRehearsalArgs(["--batch-size=100001"]),
    /BadBatchSize/,
  );
  assert.throws(
    () => parseRehearsalArgs(["--schema=bad-schema!"]),
    /BadSchema/,
  );
  assert.throws(
    () => parseRehearsalArgs(["--unknown-flag"]),
    /UnknownArgument/,
  );
  assert.throws(
    () => parseRehearsalArgs(["--confirm-target"]),
    /ConfirmTarget/,
  );

  const parsed = parseRehearsalArgs([
    "--self-contained",
    "--confirm-target=127.0.0.1",
    "--batch-size=3",
    "--tables=users,points,conversions",
    "--schema=public",
  ]);
  assert.equal(parsed.selfContained, true);
  assert.equal(parsed.confirm, "127.0.0.1");
  assert.equal(parsed.batchSize, 3);
  assert.equal(parsed.tablesRaw, "users,points,conversions");
  assert.equal(parsed.schema, "public");
});

test("validateEnvSafety enforces env-only URIs, *_FILE support, and --confirm-target fail closed", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "gogocash-rehearsal-env-"));
  try {
    const mongoFile = path.join(tmpDir, "mongo.uri");
    const pgFile = path.join(tmpDir, "pg.uri");
    const freezeFile = path.join(tmpDir, "freeze.uri");
    writeFileSync(
      mongoFile,
      "mongodb://ro:secret@mongo.internal:27017/gogocash\n",
    );
    writeFileSync(
      pgFile,
      "postgres://cp:secret@ep-demo.ap-southeast-1.aws.neon.tech/gogocash\n",
    );
    writeFileSync(
      freezeFile,
      "mongodb://fr:secret@rs-node.internal:27017/admin\n",
    );

    assert.throws(
      () =>
        validateEnvSafety({
          args: parseRehearsalArgs(["--self-contained"]),
          env: {},
        }),
      /ConfirmTarget/,
    );

    assert.throws(
      () =>
        validateEnvSafety({
          args: parseRehearsalArgs([
            "--self-contained",
            "--confirm-target=prod.example.com",
          ]),
          env: {},
        }),
      /ConfirmTarget/,
    );

    assert.throws(
      () =>
        validateEnvSafety({
          args: parseRehearsalArgs(["--confirm-target=127.0.0.1"]),
          env: {},
        }),
      /UriMissing/,
    );

    assert.throws(
      () =>
        validateEnvSafety({
          args: parseRehearsalArgs(["--confirm-target=wrong-host.neon.tech"]),
          env: { COPY_MONGO_URI_FILE: mongoFile, COPY_PG_URI_FILE: pgFile },
        }),
      /ConfirmTarget/,
    );

    assert.throws(
      () =>
        validateEnvSafety({
          args: parseRehearsalArgs([
            "--confirm-target=ep-demo.ap-southeast-1.aws.neon.tech",
            "--freeze-confirm-target=wrong-freeze.internal:27017",
          ]),
          env: {
            COPY_MONGO_URI_FILE: mongoFile,
            COPY_PG_URI_FILE: pgFile,
            FREEZE_MONGO_URI_FILE: freezeFile,
          },
        }),
      /ConfirmTarget/,
    );

    const validated = validateEnvSafety({
      args: parseRehearsalArgs([
        "--confirm-target=ep-demo.ap-southeast-1.aws.neon.tech",
        "--freeze-confirm-target=rs-node.internal:27017",
      ]),
      env: {
        COPY_MONGO_URI_FILE: mongoFile,
        COPY_PG_URI_FILE: pgFile,
        FREEZE_MONGO_URI_FILE: freezeFile,
      },
    });
    assert.equal(validated.mode, "external");
    assert.equal(validated.mongoDbName, "gogocash");
    assert.equal(validated.urisValidated, true);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("--dry-run prints full rehearsal plan and opens zero DB connections or PG19 subprocesses", async () => {
  await withTcpSpy(async (spyPort, getConnections) => {
    const spyEnv = {
      COPY_MONGO_URI: `mongodb://ro:secret@127.0.0.1:${spyPort}/gogocash`,
      COPY_PG_URI: `postgres://cp:secret@127.0.0.1:${spyPort}/postgres`,
      POSTGRES_TEST_BIN: "/nonexistent-pg-bin-must-not-run",
    };

    const selfIo = makeIo();
    let pgStarterCalled = false;
    const selfRes = await runRehearsal({
      args: parseRehearsalArgs(["--self-contained", "--dry-run"]),
      env: spyEnv,
      io: selfIo,
      pgStarter: async () => {
        pgStarterCalled = true;
        throw new Error("pgStarter must not be invoked during --dry-run");
      },
    });
    assert.equal(selfRes.ok, true);
    assert.equal(selfRes.dry, true);
    assert.equal(pgStarterCalled, false);
    assert.match(selfIo.getOut(), /dry-run: mode=self-contained/);
    assert.match(
      selfIo.getOut(),
      /dry-run: stages=pg19-migrate,fixtures,copy-initial,copy-resume,parity-clean,drift-proof-row,drift-proof-cent/,
    );
    assert.match(selfIo.getOut(), /dry-run: no change/);

    const extIo = makeIo();
    const exitCode = await main(
      ["--dry-run", "--tables=users,conversions,withdraws"],
      spyEnv,
      extIo,
    );
    assert.equal(exitCode, 0);
    assert.match(extIo.getOut(), /dry-run: mode=external/);
    assert.match(extIo.getOut(), /dry-run: tables=users,conversions,withdraws/);
    assert.match(extIo.getOut(), /dry-run: sum_tables=conversions,withdraws/);
    assert.equal(getConnections(), 0);
  });
});

test("CLI process refuses missing --confirm-target cleanly without leaking URIs", () => {
  const res = spawnSync(
    process.execPath,
    [REHEARSAL_SCRIPT, "--self-contained"],
    {
      cwd: REPO_ROOT,
      env: { ...process.env },
      encoding: "utf8",
    },
  );
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /stage3-rehearsal: refused \(ConfirmTarget\)/);

  const uriArgRes = spawnSync(
    process.execPath,
    [
      REHEARSAL_SCRIPT,
      "--dry-run",
      "postgres://user:secret_pass@127.0.0.1:5432/postgres",
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env },
      encoding: "utf8",
    },
  );
  assert.notEqual(uriArgRes.status, 0);
  assert.match(uriArgRes.stderr, /stage3-rehearsal: refused \(UriArgument\)/);
  assert.doesNotMatch(
    uriArgRes.stdout + uriArgRes.stderr,
    /secret_pass|postgres:\/\//,
  );

  const dryRes = spawnSync(
    process.execPath,
    [REHEARSAL_SCRIPT, "--self-contained", "--dry-run"],
    {
      cwd: REPO_ROOT,
      env: { ...process.env },
      encoding: "utf8",
    },
  );
  assert.equal(dryRes.status, 0);
  assert.match(dryRes.stdout, /dry-run: no change/);
});

test("real PG19 integration: end-to-end cutover rehearsal runs migrations 0001..0063, copy + --resume-from, parity & fail-closed drift proofs with zero PII leakage", async () => {
  assert.ok(findPg19BinDir(process.env));

  // Smoke-check exported fixture/client/migration helpers cleanly.
  const sampleFixtures = buildRehearsalFixtures();
  const sampleClient = createFixtureMongoClient(sampleFixtures);
  assert.equal(
    await sampleClient.db("gogocash").collection("users").countDocuments(),
    3,
  );

  const io = makeIo();
  const report = await runRehearsal({
    args: parseRehearsalArgs([
      "--self-contained",
      "--confirm-target=127.0.0.1",
      "--batch-size=2",
    ]),
    env: process.env,
    io,
    pgStarter: async (opts) => {
      const pg19 = await startThrowawayPg19(opts);
      assert.equal(pg19.migrations.appliedCount, 63);
      assert.equal(
        pg19.migrations.firstMigration,
        "0001_market_app_chrome.sql",
      );
      assert.equal(
        pg19.migrations.lastMigration,
        "0063_live_prod_mcb_and_otp_compat.sql",
      );
      // Verify re-running applyCoreMigrations helper check against empty schema path would fail closed if missing dir
      await assert.rejects(
        () =>
          applyCoreMigrations(pg19.pool, {
            schema: "bad-schema!",
          }),
        /BadSchema/,
      );
      return pg19;
    },
  });

  assert.equal(report.ok, true);
  assert.equal(report.mode, "self-contained");
  assert.equal(report.migrations.appliedCount, 63);
  assert.equal(Object.keys(report.initialCopy).length, 204);
  assert.equal(report.initialCopy.membership_tiers.rows, 1);
  assert.equal(report.initialCopy.users.rows, 3);
  assert.equal(report.initialCopy.users.childRows, 2);
  assert.equal(report.initialCopy.conversions.rows, 4);
  assert.equal(report.initialCopy.usermycashbacks, undefined);
  assert.equal(report.initialCopy.user_mycashbacks.rows, 2);
  assert.equal(report.initialCopy.user_mycashbacks.childRows, 1);
  assert.equal(report.initialCopy.market_app_chrome.rows, 2);
  assert.equal(report.initialCopy.ops_alert_deliveries.rows, 3);
  assert.equal(report.initialCopy.quest_task_contributions.rows, 1);
  assert.equal(report.initialCopy.fx_rate_snapshots.rows, 1);
  assert.equal(report.initialCopy.brand_groupings.rows, 1);
  assert.equal(report.initialCopy.notification_deliveries.rows, 2);
  assert.equal(report.initialCopy.subscriptions.rows, 1);
  assert.equal(report.initialCopy.shop_links.rows, 1);
  assert.equal(report.initialCopy.quest_reconciliation_cursors.rows, 1);
  assert.equal(report.initialCopy.spend_txs.rows, 1);
  assert.equal(report.initialCopy.commerce_orders.rows, 1);
  assert.equal(report.initialCopy.terms_acceptances.rows, 1);
  assert.equal(report.initialCopy.missingorders.rows, 1);
  assert.equal(report.initialCopy.spend_import_jobs.rows, 1);
  assert.equal(report.initialCopy.catalog_products.rows, 1);
  assert.equal(report.initialCopy.referralpayouts.rows, 1);
  assert.equal(report.initialCopy.referral_attribution_repairs.rows, 1);
  assert.equal(report.resumeProof.exercised, true);
  assert.equal(report.resumeProof.resumedRows, 2);
  assert.equal(report.parityClean.ok, true);
  assert.equal(report.driftProofs.rowDriftDetected, true);
  assert.equal(report.driftProofs.rowDriftRecovered, true);
  assert.equal(report.driftProofs.centDriftDetected, true);
  assert.equal(report.driftProofs.checksumDriftDetected, true);

  const combinedLogs = io.getOut() + "\n" + io.getErr();
  assert.match(combinedLogs, /step: pg19 migrated 63 files/);
  assert.match(
    combinedLogs,
    /step: resume-from verified \(conversions:aa0303\.\.\. rows=2\)/,
  );
  assert.match(combinedLogs, /step: parity verified clean/);
  assert.match(combinedLogs, /step: drift-proof-row detected \(aa0112\.\.\.\)/);
  assert.match(
    combinedLogs,
    /step: drift-proof-row repaired and parity restored/,
  );
  assert.match(
    combinedLogs,
    /step: drift-proof-cent detected \(aa0401\.\.\.\[amount_net\]\)/,
  );
  assert.match(
    combinedLogs,
    /step: drift-proof-checksum detected compensating 0\.01 drift/,
  );
  assert.match(combinedLogs, /step: stage3 rehearsal complete/);

  // Zero PII, zero credentials, zero full 24-hex doc IDs in logs
  assert.doesNotMatch(
    combinedLogs,
    /rehearsal-pii-1@example\.com|\+66899990001|Rehearsal Secret Recipient|Rehearsal Secret Holder|999888777666|0899990001|pgtest|postgres:\/\/|mongodb:\/\/|aa0112000000000000000000|aa0401000000000000000000/,
  );
});

test("stage3-rehearsal --include-reverse --dry-run includes reverse-replay stage", async () => {
  const args = parseRehearsalArgs([
    "--self-contained",
    "--include-reverse",
    "--dry-run",
  ]);
  assert.equal(args.includeReverse, true);
  const io = makeIo();
  const res = await runRehearsal({ args, io });
  assert.equal(res.ok, true);
  assert.equal(res.dry, true);
  assert.match(io.getOut(), /reverse-replay/);
});

test("stage3-rehearsal --self-contained --include-reverse exercises PG->Mongo reverse replay + idempotency + trigger removal", async () => {
  const pgBin = findPg19BinDir();
  if (!pgBin) return;
  const io = makeIo();
  const report = await runRehearsal({
    args: parseRehearsalArgs([
      "--self-contained",
      "--include-reverse",
      "--confirm-target=127.0.0.1",
    ]),
    env: process.env,
    io,
  });
  assert.equal(report.ok, true);
  assert.equal(report.reverseRehearsal?.ok, true);
  assert.equal(report.reverseRehearsal?.applied, 1);
  assert.equal(report.reverseRehearsal?.idempotentApplied, 0);
  assert.match(io.getOut(), /step: reverse-replay verified/);
  assert.equal(typeof runReverseRehearsal, "function");
});
