/**
 * The model-based variant of the Prisma candidate (#6341, added 16 Nov 2026).
 *
 * cases.mjs is written at the SQL level, so a library's own query API cannot
 * run it. This file holds the cases that have a natural Prisma-native form,
 * written with the generated model client: the transaction at an isolation
 * level, the serializable conflict and its retry, the rollback, the 20-digit
 * amount, the timestamp, and doubles. The assertions are the ones of
 * cases.mjs; where the model client changes what can be asserted, the case
 * says so. The row lock, session state, statement styles and channel binding
 * cases have no model form and are run only by the raw variant.
 *
 * Same environment as run.test.mjs: NEON_LIBRARY_TEST_URL and
 * NEON_LIBRARY_TEST_CONFIRM_HOST. `npm run test:local` sets both.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

import { codePathOf, sqlstateOf } from "./adapters/prisma-raw.mjs";
import { Prisma, PrismaClient } from "./prisma/generated/client.ts";

const connectionString = process.env.NEON_LIBRARY_TEST_URL;
if (!connectionString) {
  throw new Error("NEON_LIBRARY_TEST_URL is not set. See README.md.");
}
{
  const url = new URL(connectionString);
  if (
    url.searchParams.has("host") ||
    url.searchParams.has("hostaddr") ||
    process.env.NEON_LIBRARY_TEST_CONFIRM_HOST !== url.hostname
  ) {
    throw new Error(
      "NEON_LIBRARY_TEST_CONFIRM_HOST must equal the host of NEON_LIBRARY_TEST_URL, and the string must carry no host parameter. See README.md.",
    );
  }
}

const SCHEMA = `neon_library_test_${randomBytes(6).toString("hex")}`;
const poolOptions = { connectionString, enableChannelBinding: true };
const results = new Map();
const pools = [];

function clientOn(max) {
  const pool = new pg.Pool({ ...poolOptions, max });
  pools.push(pool);
  return new PrismaClient({ adapter: new PrismaPg(pool, { schema: SCHEMA }) });
}

const LEVELS = {
  "read committed": Prisma.TransactionIsolationLevel.ReadCommitted,
  "repeatable read": Prisma.TransactionIsolationLevel.RepeatableRead,
  serializable: Prisma.TransactionIsolationLevel.Serializable,
};

let shared;
let single;

before(async () => {
  const admin = new pg.Client(poolOptions);
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${SCHEMA}`);
    await admin.query(
      `CREATE TABLE ${SCHEMA}.t_prisma_native (k int PRIMARY KEY, v int, amount numeric(20,6), at timestamptz)`,
    );
    await admin.query(
      `CREATE TABLE ${SCHEMA}.t_prisma_dbl (k int PRIMARY KEY, x double precision)`,
    );
  } finally {
    await admin.end().catch(() => {});
  }
  shared = clientOn(4);
  single = clientOn(1);
});

after(async () => {
  await Promise.all([shared?.$disconnect(), single?.$disconnect()]);
  await Promise.all(pools.map((pool) => pool.end()));
  const admin = new pg.Client(poolOptions);
  try {
    await admin.connect();
    await admin.query("SET lock_timeout = '15s'");
    await admin.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  } finally {
    await admin.end().catch(() => {});
  }
  const lines = [
    "",
    "| Case (model client) | prisma_native |",
    "| --- | --- |",
    ...[...results].map(([title, { outcome, notes }]) => {
      const text = Object.entries(notes ?? {})
        .map(([label, value]) => `${label}: ${value}`)
        .join("; ");
      return `| ${title} | ${outcome}${text ? ` (${text})` : ""} |`;
    }),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
});

/** One case: records pass or FAIL with notes, and rethrows a failure. */
function nativeCase(title, run) {
  test(title, async () => {
    try {
      results.set(title, { outcome: "pass", notes: await run() });
    } catch (error) {
      results.set(title, {
        outcome: "FAIL",
        notes: { error: error.code ?? error.constructor.name },
      });
      throw error;
    }
  });
}

nativeCase("The isolation level asked for is the level in force", async () => {
  for (const level of Object.keys(LEVELS)) {
    const rows = await shared.$transaction(
      (tx) => tx.$queryRaw`SHOW transaction_isolation`,
      { isolationLevel: LEVELS[level] },
    );
    assert.equal(rows[0].transaction_isolation, level);
  }
});

nativeCase(
  "Two serializable transactions that conflict: one fails with 40001, and a retry of the whole function succeeds",
  async () => {
    await shared.cell.createMany({
      data: [
        { k: 20, v: 0 },
        { k: 21, v: 0 },
      ],
    });
    const seen = [];
    let readsDone = 0;
    let release;
    const bothRead = new Promise((resolve) => (release = resolve));
    const attempts = process.env.NEON_LIBRARY_TEST_NO_RETRY === "1" ? 1 : 4;
    const run = async (key) => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await shared.$transaction(
            async (tx) => {
              const rows = await tx.cell.findMany({
                where: { k: { in: [20, 21] } },
              });
              const total = rows.reduce((sum, row) => sum + row.v, 0);
              if (attempt === 1) {
                readsDone += 1;
                if (readsDone === 2) release();
                await bothRead;
              }
              await tx.cell.update({
                where: { k: key },
                data: { v: total + 1 },
              });
            },
            { isolationLevel: LEVELS.serializable },
          );
        } catch (error) {
          const code = sqlstateOf(error);
          if (code === "40001") {
            seen.push(
              `${error.constructor.name} ${error.code ?? "(no code)"}, SQLSTATE on ${codePathOf(error)}`,
            );
          }
          if (code !== "40001" || attempt >= attempts) throw error;
        }
      }
    };
    await Promise.all([run(20), run(21)]);
    assert.ok(seen.length >= 1, "no serialization failure was raised");
    const rows = await shared.cell.findMany({
      where: { k: { in: [20, 21] } },
      orderBy: { v: "asc" },
    });
    assert.deepEqual(
      rows.map((row) => row.v),
      [1, 2],
    );
    return {
      "serialization failures seen": seen.length,
      "what Prisma threw": [...new Set(seen)].join(", "),
    };
  },
);

nativeCase(
  "Work that fails leaves nothing written, hands back its own error, and leaves the connection usable",
  async () => {
    const mine = new Error("the work failed");
    let thrown;
    try {
      await single.$transaction(async (tx) => {
        await tx.cell.create({ data: { k: 50, v: 1 } });
        throw mine;
      });
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown === mine || thrown?.cause === mine);
    assert.equal(await single.cell.count({ where: { k: 50 } }), 0);

    await single.cell.create({ data: { k: 51, v: 0 } });
    const notes = {};
    try {
      await single.$transaction(async (tx) => {
        await tx.cell.create({ data: { k: 52, v: 1 } });
        try {
          await tx.cell.create({ data: { k: 51, v: 9 } });
        } catch (error) {
          notes["duplicate is"] =
            `${error.constructor.name} ${error.code}, SQLSTATE ${sqlstateOf(error)}, constraint ${error.meta?.driverAdapterError?.cause?.constraint?.index}`;
          try {
            await tx.cell.findMany();
          } catch (next) {
            notes["next statement is"] =
              `${next.constructor.name} ${next.code}, SQLSTATE ${sqlstateOf(next)}`;
            assert.equal(sqlstateOf(next), "25P02");
          }
          throw error;
        }
      });
    } catch (error) {
      assert.equal(sqlstateOf(error), "23505");
    }
    assert.deepEqual(
      (
        await single.cell.findMany({
          where: { k: { in: [51, 52] } },
          orderBy: { k: "asc" },
        })
      ).map((row) => row.k),
      [51],
    );
    const state =
      await single.$queryRaw`SELECT now() = statement_timestamp() AS idle`;
    assert.equal(
      state[0].idle,
      true,
      "the connection is still in a transaction",
    );
    return notes;
  },
);

nativeCase(
  "An amount with 6 decimals and 20 digits comes back as the same text, and a sum of 10,000 is exact",
  async () => {
    const amount = "12345678901234.123456";
    await shared.cell.create({ data: { k: 30, amount } });
    const row = await shared.cell.findUnique({ where: { k: 30 } });
    const notes = {
      "JS type": row.amount.constructor.name,
      "toString() of the stored value": row.amount.toString(),
    };
    assert.equal(row.amount.toFixed(6), amount);
    await shared.cell.createMany({
      data: Array.from({ length: 10_000 }, (_, i) => ({
        k: 1000 + i,
        amount,
      })),
    });
    const { _sum } = await shared.cell.aggregate({
      _sum: { amount: true },
      where: { k: { gte: 1000 } },
    });
    const expected = (12345678901234123456n * 10000n).toString();
    const text = `${expected.slice(0, -6)}.${expected.slice(-6)}`;
    notes["sum, toString()"] = _sum.amount.toString();
    notes["sum, toFixed(6)"] = _sum.amount.toFixed(6);
    notes["sum toString() is the server text"] =
      _sum.amount.toString() === text;
    assert.equal(_sum.amount.toFixed(6), text);
    return notes;
  },
);

nativeCase("A timestamp keeps its milliseconds", async () => {
  const moment = new Date("2026-11-14T12:34:56.789Z");
  await shared.cell.create({ data: { k: 40, at: moment } });
  const row = await shared.cell.findUnique({ where: { k: 40 } });
  assert.ok(row.at instanceof Date);
  assert.equal(row.at.toISOString(), moment.toISOString());
  const found = await shared.cell.findFirst({ where: { at: moment } });
  assert.equal(found?.k, 40);
  return { "model returns": "a Date" };
});

nativeCase("Doubles round-trip", async () => {
  const values = [0.1 + 0.2, 5e-324, Number.MAX_VALUE, -0];
  const names = ["0.1+0.2", "5e-324", "Number.MAX_VALUE", "-0"];
  const notes = {};
  const failures = [];
  const read = (row, route, i) => {
    notes[`${route} ${names[i]}`] = Object.is(row.x, values[i])
      ? "same"
      : `became ${Object.is(row.x, -0) ? "-0" : row.x}`;
    // A JS -0 reaches the server as "0" with `pg` as well (String(-0) is
    // "0"), so it is not asserted.
    if (i !== 3 && !Object.is(row.x, values[i]))
      failures.push(`${route} ${names[i]}`);
  };
  for (const [i, x] of values.entries()) {
    // The model client, one value per call.
    try {
      await shared.dbl.create({ data: { k: i + 1, x } });
      read(await shared.dbl.findUnique({ where: { k: i + 1 } }), "model", i);
    } catch (error) {
      notes[`model ${names[i]}`] = `write refused (${error.code})`;
      failures.push(`model ${names[i]}`);
    }
    // The raw API, a bound parameter.
    try {
      await shared.$executeRawUnsafe(
        "INSERT INTO " + SCHEMA + ".t_prisma_dbl (k, x) VALUES ($1, $2)",
        100 + i,
        x,
      );
      const rows = await shared.$queryRawUnsafe(
        "SELECT x FROM " + SCHEMA + ".t_prisma_dbl WHERE k = $1",
        100 + i,
      );
      read(rows[0], "raw", i);
    } catch (error) {
      notes[`raw ${names[i]}`] = `write refused (${error.code})`;
      failures.push(`raw ${names[i]}`);
    }
  }
  assert.deepEqual(failures, [], JSON.stringify(notes));
  return notes;
});
