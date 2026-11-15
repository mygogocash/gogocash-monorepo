/**
 * The cases every candidate library must pass (#6341, Stage 0 of the Neon
 * move, plan on #2137). Each case takes an adapter, so the same statements
 * run through `pg`, Kysely and Drizzle.
 *
 * An adapter gives:
 *   run(text, params)      one statement outside a transaction, rows back
 *   tx(level, work)        `work({ run })` inside one transaction at `level`
 *   errorCode(error)       the SQLSTATE of a failure, however the library wraps it
 *   named(name, text, params)   a named prepared statement, or undefined
 *
 * A case returns nothing, or an object of notes that goes into the results.
 */
import assert from "node:assert/strict";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** SQLSTATE of a serialization failure. */
const SERIALIZATION_FAILURE = "40001";

/** Fails a step that never ends, so a broken barrier cannot hang the run. */
function within(ms, promise, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out: ${what}`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * Runs the whole function again when it fails with a serialization failure,
 * as the money rules ask. NEON_LIBRARY_TEST_NO_RETRY=1 switches the retry
 * off, to show that the conflict case then fails.
 */
async function retrying(adapter, level, work, seen) {
  const attempts = process.env.NEON_LIBRARY_TEST_NO_RETRY === "1" ? 1 : 4;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await adapter.tx(level, (tx) => work(tx, attempt));
    } catch (error) {
      const code = adapter.errorCode(error);
      if (code === SERIALIZATION_FAILURE) seen.push(adapter.codePath(error));
      if (code !== SERIALIZATION_FAILURE || attempt >= attempts) throw error;
    }
  }
}

export const CASES = [
  {
    id: "isolation",
    title: "The isolation level asked for is the level in force",
    async run(adapter) {
      for (const level of [
        "read committed",
        "repeatable read",
        "serializable",
      ]) {
        const rows = await adapter.tx(level, (tx) =>
          tx.run("SHOW transaction_isolation"),
        );
        assert.equal(rows[0].transaction_isolation, level);
      }
    },
  },
  {
    id: "row-lock",
    title:
      "A locked row makes a second transaction wait, and it then sees the write",
    async run(adapter, { table }) {
      await adapter.run(`INSERT INTO ${table} (k, v) VALUES (10, 0)`);
      let locked;
      const hasLock = new Promise((resolve) => (locked = resolve));
      const first = adapter.tx("read committed", async (tx) => {
        await tx.run(`SELECT v FROM ${table} WHERE k = 10 FOR UPDATE`);
        locked();
        await sleep(300);
        await tx.run(`UPDATE ${table} SET v = 41 WHERE k = 10`);
      });
      await within(
        5000,
        Promise.race([hasLock, first]),
        "the first transaction took its lock",
      );
      const started = Date.now();
      const second = adapter.tx("read committed", (tx) =>
        tx.run(`SELECT v FROM ${table} WHERE k = 10 FOR UPDATE`),
      );
      const [, rows] = await within(
        5000,
        Promise.all([first, second]),
        "both transactions ended",
      );
      assert.equal(rows[0].v, 41);
      assert.ok(
        Date.now() - started >= 200,
        "the second transaction did not wait",
      );
    },
  },
  {
    id: "serializable-retry",
    title:
      "Two serializable transactions that conflict: one fails with 40001, and a retry of the whole function succeeds",
    async run(adapter, { table }) {
      await adapter.run(`INSERT INTO ${table} (k, v) VALUES (20, 0), (21, 0)`);
      const seen = [];
      let readsDone = 0;
      let release;
      const bothRead = new Promise((resolve) => (release = resolve));
      // Each transaction reads both rows, waits until the other has read too,
      // then writes its own row from what it read: a write skew.
      const work = (key) => async (tx, attempt) => {
        const rows = await tx.run(
          `SELECT coalesce(sum(v), 0)::int AS total FROM ${table} WHERE k IN (20, 21)`,
        );
        if (attempt === 1) {
          readsDone += 1;
          if (readsDone === 2) release();
          await within(5000, bothRead, "both transactions read");
        }
        await tx.run(`UPDATE ${table} SET v = $1 WHERE k = $2`, [
          rows[0].total + 1,
          key,
        ]);
      };
      await Promise.all([
        retrying(adapter, "serializable", work(20), seen),
        retrying(adapter, "serializable", work(21), seen),
      ]);
      assert.ok(seen.length >= 1, "no serialization failure was raised");
      const rows = await adapter.run(
        `SELECT v FROM ${table} WHERE k IN (20, 21) ORDER BY v`,
      );
      // One ran alone (0 + 1), the other ran again after it (1 + 1).
      assert.deepEqual(
        rows.map((row) => row.v),
        [1, 2],
      );
      return {
        "serialization failures seen": seen.length,
        "SQLSTATE found on": [...new Set(seen)].join(", "),
      };
    },
  },
  {
    id: "rollback",
    title:
      "Work that fails leaves nothing written, hands back its own error, and leaves the connection usable",
    // One connection, so the statement after the failure runs on the very
    // connection the failed transaction used.
    singleConnection: true,
    async run(adapter, { table }) {
      const sessionSettings = () =>
        adapter.run(
          "SELECT name, setting FROM pg_settings WHERE source = 'session' ORDER BY name",
        );
      const settingsBefore = await sessionSettings();
      // 1. The work throws its own error after a write.
      const mine = new Error("the work failed");
      let thrown;
      try {
        await adapter.tx("read committed", async (tx) => {
          await tx.run(`INSERT INTO ${table} (k, v) VALUES (50, 1)`);
          throw mine;
        });
      } catch (error) {
        thrown = error;
      }
      const sameError = thrown === mine;
      assert.ok(
        sameError || thrown?.cause === mine,
        "the error handed back is not the one the work threw",
      );
      assert.deepEqual(
        await adapter.run(`SELECT v FROM ${table} WHERE k = 50`),
        [],
        "the write of a failed transaction is still there",
      );

      // 2. A statement fails inside the transaction. The next statement in
      // it is refused (25P02), and nothing is written.
      await adapter.run(`INSERT INTO ${table} (k, v) VALUES (51, 0)`);
      let afterFailure;
      let duplicate;
      try {
        await adapter.tx("read committed", async (tx) => {
          await tx.run(`INSERT INTO ${table} (k, v) VALUES (52, 1)`);
          try {
            await tx.run(`INSERT INTO ${table} (k, v) VALUES (51, 9)`);
          } catch (error) {
            duplicate = adapter.errorCode(error);
            try {
              await tx.run("SELECT 1 AS n");
            } catch (next) {
              afterFailure = adapter.errorCode(next);
            }
            throw error;
          }
        });
      } catch (error) {
        assert.equal(adapter.errorCode(error), "23505");
      }
      assert.equal(duplicate, "23505");
      assert.equal(afterFailure, "25P02");
      assert.deepEqual(
        await adapter.run(
          `SELECT k FROM ${table} WHERE k IN (51, 52) ORDER BY k`,
        ),
        [{ k: 51 }],
      );

      // 3. The connection is not left inside a transaction, and its session
      // settings are what they were. Inside a transaction `now()` is the
      // moment it began, so it differs from the statement's own time; outside
      // one they are equal. (An id is only assigned to a transaction that
      // wrote, so asking for the id would miss an empty open transaction.)
      // The statement must stay without parameters: with one, the driver uses
      // the extended protocol, where now() is taken at Parse and the other
      // at Execute, and the two differ outside a transaction as well.
      const state = await adapter.run(
        "SELECT now() = statement_timestamp() AS idle",
      );
      assert.equal(
        state[0].idle,
        true,
        "the connection is still inside a transaction",
      );
      assert.deepEqual(await sessionSettings(), settingsBefore);
      return {
        "the error handed back is": sameError
          ? "the error the work threw"
          : "a wrapper, with the work error on `cause`",
      };
    },
  },
  {
    id: "amount",
    title:
      "An amount with 6 decimals and 20 digits comes back as the same text, and a sum of 10,000 is exact",
    async run(adapter, { table }) {
      const amount = "12345678901234.123456";
      await adapter.run(`INSERT INTO ${table} (k, amount) VALUES (30, $1)`, [
        amount,
      ]);
      const rows = await adapter.run(
        `SELECT amount FROM ${table} WHERE k = 30`,
      );
      assert.equal(typeof rows[0].amount, "string");
      assert.equal(rows[0].amount, amount);
      const sum = await adapter.run(
        "SELECT sum($1::numeric(20,6)) AS total FROM generate_series(1, 10000)",
        [amount],
      );
      const expected = (12345678901234123456n * 10000n).toString();
      assert.equal(
        sum[0].total,
        `${expected.slice(0, -6)}.${expected.slice(-6)}`,
      );
    },
  },
  {
    id: "timestamp",
    title: "A timestamp keeps its milliseconds",
    async run(adapter, { table }) {
      const moment = new Date("2026-11-14T12:34:56.789Z");
      await adapter.run(`INSERT INTO ${table} (k, at) VALUES (40, $1)`, [
        moment,
      ]);
      const rows = await adapter.run(`SELECT at FROM ${table} WHERE k = 40`);
      // `pg` parses the value into a Date. A library may switch that off and
      // hand back the server's text; either way the instant must be the same.
      const value = rows[0].at;
      const returned =
        value instanceof Date ? "a Date" : `text (${typeof value})`;
      assert.equal(new Date(value).toISOString(), moment.toISOString());
      return { "raw SQL returns": returned };
    },
  },
  {
    id: "session-state",
    title: "No statement outside a transaction changes session state",
    // One connection, so "before" and "after" are the same session.
    singleConnection: true,
    async run(adapter) {
      const sessionSettings = () =>
        adapter.run(
          "SELECT name, setting FROM pg_settings WHERE source = 'session' ORDER BY name",
        );
      const before = await sessionSettings();
      await adapter.tx("serializable", (tx) => tx.run("SELECT 1 AS n"));
      await adapter.run("SELECT $1::int AS n", [1]);
      assert.deepEqual(await sessionSettings(), before);
      const level = await adapter.run("SHOW transaction_isolation");
      assert.equal(level[0].transaction_isolation, "read committed");
    },
  },
  {
    id: "statement-styles",
    title: "Which statement styles work",
    singleConnection: true,
    async run(adapter) {
      const attempt = async (work) => {
        try {
          const rows = await work();
          assert.equal(rows[0].n, 7);
          return "works";
        } catch (error) {
          return `refused (${adapter.errorCode(error) ?? error.constructor.name})`;
        }
      };
      const notes = {
        plain: await attempt(() => adapter.run("SELECT 7 AS n")),
        parameterised: await attempt(() =>
          adapter.run("SELECT $1::int AS n", [7]),
        ),
        "named prepared": adapter.named
          ? await attempt(() =>
              adapter.named("spike_named", "SELECT $1::int AS n", [7]),
            )
          : "not used by this adapter",
        "SQL-level PREPARE": await attempt(() =>
          adapter.tx("read committed", async (tx) => {
            await tx.run("PREPARE spike_sql (int) AS SELECT $1 AS n");
            try {
              return await tx.run("EXECUTE spike_sql (7)");
            } finally {
              // After a failed EXECUTE the transaction is aborted and this
              // fails too: it must not replace the first error.
              await tx.run("DEALLOCATE spike_sql").catch(() => {});
            }
          }),
        ),
      };
      // Plain and parameterised statements are the ones the API needs.
      assert.equal(notes.plain, "works");
      assert.equal(notes.parameterised, "works");
      return notes;
    },
  },
  {
    id: "channel-binding",
    title: "The connection opens with channel binding",
    async run(adapter, { mechanism }) {
      // Every adapter runs on the same `pg` pool, opened with
      // `enableChannelBinding`. `pg` uses channel binding when the server
      // offers it and has no "require" setting, so the suite checks the
      // mechanism that was used.
      const rows = await adapter.run("SELECT 1 AS n");
      assert.equal(rows[0].n, 1);
      assert.equal(mechanism, "SCRAM-SHA-256-PLUS");
      return { mechanism };
    },
  },
];
