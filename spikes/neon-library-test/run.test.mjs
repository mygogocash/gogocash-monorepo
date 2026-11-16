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
import { create as createPrismaRaw } from "./adapters/prisma-raw.mjs";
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
/** The parts of the connection string that must never reach the output. */
const SECRET_PARTS = [];
{
  let host = "";
  try {
    const url = new URL(connectionString);
    host = url.hostname;
    // The driver lets a `host` or `hostaddr` parameter replace the host of
    // the URL, which would walk around the comparison below.
    if (url.searchParams.has("host") || url.searchParams.has("hostaddr")) {
      throw new Error("parameter");
    }
    for (const part of [url.hostname, url.username, url.password]) {
      if (part) SECRET_PARTS.push(part, decodeURIComponent(part));
    }
  } catch (error) {
    throw new Error(
      error?.message === "parameter"
        ? "NEON_LIBRARY_TEST_URL must not carry a host or hostaddr parameter."
        : "NEON_LIBRARY_TEST_URL is not a URL.",
    );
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

/** A text with every part of the connection string replaced. */
function redacted(text) {
  let out = String(text ?? "");
  // Longest first, so a part that contains another is replaced whole.
  for (const part of [...SECRET_PARTS].sort((a, b) => b.length - a.length)) {
    out = out.split(part).join("[redacted]");
  }
  return out;
}

/**
 * A driver error can carry the host name. Hand on its class, its SQLSTATE
 * and its message with every part of the connection string replaced.
 */
function withoutHost(error) {
  if (error instanceof assert.AssertionError) return error;
  const code = error?.code ?? error?.cause?.code;
  const message = redacted(error?.message);
  const safe = new Error(
    `${error?.constructor?.name ?? "Error"}${code ? ` (${code})` : ""}${message ? `: ${message}` : ""}`,
  );
  safe.code = code;
  return safe;
}

const ADAPTERS = [
  { create: createPg, name: "pg", version: versionOf("pg") },
  { create: createKysely, name: "kysely", version: versionOf("kysely") },
  { create: createDrizzle, name: "drizzle", version: versionOf("drizzle-orm") },
  {
    create: createPrismaRaw,
    name: "prisma_raw",
    version: versionOf("@prisma/client"),
  },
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
  try {
    await client.connect();
    const version = (await client.query("SHOW server_version")).rows[0];
    return { used, version: version.server_version };
  } finally {
    // An open connection keeps the process alive: close it on failure too.
    await client.end().catch(() => {});
  }
}

before(async () => {
  try {
    ({ used: mechanism, version: serverVersion } = await readMechanism());
    const client = new pg.Client(poolOptions);
    try {
      await client.connect();
      await client.query(`CREATE SCHEMA ${SCHEMA}`);
    } finally {
      await client.end().catch(() => {});
    }
  } catch (error) {
    if (error?.code === "42501") {
      throw new Error(
        "could not create the schema (42501): the role needs CREATE on the database. See README.md.",
      );
    }
    throw withoutHost(error);
  }
});

after(async () => {
  const client = new pg.Client(poolOptions);
  try {
    await client.connect();
    // A case that timed out can leave a transaction holding a lock: do not
    // wait for it for ever.
    await client.query("SET lock_timeout = '15s'");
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
