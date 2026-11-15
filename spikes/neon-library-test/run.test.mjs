/**
 * Runs every case against every adapter (#6341).
 *
 *   NEON_LIBRARY_TEST_URL   the connection string. Read here, never printed.
 *   NEON_LIBRARY_TEST_NO_RETRY=1   switches the 40001 retry off.
 *
 * `npm run test:local` starts a throwaway PostgreSQL 18 and sets the variable.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import pg from "pg";

import { create as createDrizzle } from "./adapters/drizzle.mjs";
import { create as createKysely } from "./adapters/kysely.mjs";
import { create as createPg } from "./adapters/pg.mjs";
import { CASES } from "./cases.mjs";

/** The installed version, read from the package itself. */
const versionOf = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`./node_modules/${name}/package.json`, import.meta.url),
      "utf8",
    ),
  ).version;

const connectionString = process.env.NEON_LIBRARY_TEST_URL;
if (!connectionString) {
  throw new Error("NEON_LIBRARY_TEST_URL is not set. See README.md.");
}

// The suite creates a schema and drops it. A second variable must name the
// host it is allowed to do that on, so a connection string pasted by mistake
// (another project, another branch's endpoint) is refused before any
// statement runs. The host is compared, never printed.
{
  let host = "";
  try {
    host = new URL(connectionString).hostname;
  } catch {
    throw new Error("NEON_LIBRARY_TEST_URL is not a URL.");
  }
  if (!host || process.env.NEON_LIBRARY_TEST_CONFIRM_HOST !== host) {
    throw new Error(
      "NEON_LIBRARY_TEST_CONFIRM_HOST must equal the host of NEON_LIBRARY_TEST_URL. See README.md.",
    );
  }
}

/**
 * Everything the suite writes lives in one schema of its own, with a random
 * name, so it cannot touch a table that was there before, and one DROP
 * removes all of it.
 */
const SCHEMA = `neon_library_test_${randomBytes(6).toString("hex")}`;

/** A driver error can carry the host name: hand on its class and SQLSTATE only. */
function withoutHost(error) {
  const code = error?.code ?? error?.cause?.code;
  const safe = new Error(
    `${error?.constructor?.name ?? "Error"}${code ? ` (${code})` : ""}`,
  );
  if (error instanceof assert.AssertionError) return error;
  safe.code = code;
  return safe;
}

const ADAPTERS = [
  { create: createPg, name: "pg", version: versionOf("pg") },
  { create: createKysely, name: "kysely", version: versionOf("kysely") },
  { create: createDrizzle, name: "drizzle", version: versionOf("drizzle-orm") },
];

const poolOptions = { connectionString, enableChannelBinding: true };
const results = new Map();
let mechanism = "not read";
let serverVersion = "not read";

/** The SASL mechanism one fresh connection used, read while it signs in. */
async function readMechanism() {
  const client = new pg.Client(poolOptions);
  let used = "no SASL sign-in";
  client.connection.on("authenticationSASLContinue", () => {
    used = client.saslSession?.mechanism ?? used;
  });
  await client.connect();
  const version = (await client.query("SHOW server_version")).rows[0];
  await client.end();
  return { used, version: version.server_version };
}

before(async () => {
  try {
    ({ used: mechanism, version: serverVersion } = await readMechanism());
    const client = new pg.Client(poolOptions);
    await client.connect();
    await client.query(`CREATE SCHEMA ${SCHEMA}`);
    await client.end();
  } catch (error) {
    throw withoutHost(error);
  }
});

after(async () => {
  const client = new pg.Client(poolOptions);
  try {
    await client.connect();
    await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  } catch (error) {
    throw withoutHost(error);
  } finally {
    await client.end().catch(() => {});
  }
});

for (const candidate of ADAPTERS) {
  describe(`${candidate.name} ${candidate.version}`, () => {
    const table = `${SCHEMA}.t_${candidate.name}`;
    const pools = [];
    const adapterOn = (max) => {
      const pool = new pg.Pool({ ...poolOptions, max });
      pools.push(pool);
      return candidate.create(pool);
    };
    let shared;
    let single;

    before(async () => {
      try {
        shared = adapterOn(4);
        single = adapterOn(1);
        await shared.run(
          `CREATE TABLE ${table} (k int PRIMARY KEY, v int, amount numeric(20,6), at timestamptz)`,
        );
      } catch (error) {
        throw withoutHost(error);
      }
    });

    after(async () => {
      // The schema, with this table, is dropped once at the end.
      await Promise.all(pools.map((pool) => pool.end()));
    });

    for (const item of CASES) {
      test(item.title, async () => {
        const key = `${item.id}|${candidate.name}`;
        try {
          const notes = await item.run(
            item.singleConnection ? single : shared,
            {
              table,
              mechanism,
            },
          );
          results.set(key, { outcome: "pass", notes });
        } catch (error) {
          // The message of a driver error can carry a host name: keep the
          // class and the SQLSTATE only.
          results.set(key, {
            outcome: "FAIL",
            notes: {
              error: error.code ?? error.cause?.code ?? error.constructor.name,
            },
          });
          throw withoutHost(error);
        }
      });
    }
  });
}

after(() => {
  const cell = (id, name) => {
    const result = results.get(`${id}|${name}`);
    if (!result) return "not run";
    const notes = Object.entries(result.notes ?? {})
      .map(([label, value]) => `${label}: ${value}`)
      .join("; ");
    return notes ? `${result.outcome} (${notes})` : result.outcome;
  };
  const lines = [
    `Server: PostgreSQL ${serverVersion}. Node ${process.version}.`,
    "",
    `| Case | ${ADAPTERS.map((a) => `${a.name} ${a.version}`).join(" | ")} |`,
    `| --- | ${ADAPTERS.map(() => "---").join(" | ")} |`,
    ...CASES.map(
      (item) =>
        `| ${item.title} | ${ADAPTERS.map((a) => cell(item.id, a.name)).join(" | ")} |`,
    ),
  ];
  process.stdout.write(`\n${lines.join("\n")}\n`);
});
