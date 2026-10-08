#!/usr/bin/env node
/**
 * Every-user parity with a Postgres side (#3011 PAR2).
 *
 * apps/api cannot load `pg` (decision 17), so the Postgres gatherer and this
 * CLI live here. Dry proof mode gathers one HMAC-described member from
 * Postgres only. Dual-store compare against a second Mongo stays on
 * `npm run parity:all-users -w gogocash-api -- --target=mongo`.
 *
 * Switched by the operator: nothing runs unless this command is started.
 * Value-free stdout only.
 */

import { createHmac } from "node:crypto";
import { readFileSync, openSync, fstatSync, closeSync, constants } from "node:fs";

import { connectPg } from "../src/sql/pg.ts";
import { describePostgresGather } from "../src/parity/describe.ts";
import { gatherForUserPostgres } from "../src/parity/gather-postgres.ts";
import { postgresParitySide } from "../src/parity/postgres-side.ts";
import { PARITY_SECTIONS } from "../src/parity/sections.ts";

const USAGE = `parity-all-users (migration-compare): Postgres side of plan §9.5 (#3011 PAR2).

  node bin/parity-all-users.ts --database=<name> [--user=<24-hex>] [--list-limit=<n>]

Environment:
  PARITY_PG_URL              postgres URL (required; never printed)
  PARITY_HMAC_KEY_FILE       0600 file with ≥ 64 hex characters (required)

Options:
  --database=<name>          application database name for raw.docs ns prefix
  --user=<24-hex>            gather one member (value-free description)
  --list-limit=<n>           list up to n member ids as HMAC digests (default 0)
  --help

Exit: 0 ok; 2 usage; 1 runtime.`;

async function main(argv: string[]): Promise<number> {
  if (argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  let opts: {
    database: string | null;
    user: string | null;
    listLimit: number;
  };
  try {
    opts = parseArgs(argv);
  } catch {
    return usage("unrecognised argument.");
  }
  const url = process.env.PARITY_PG_URL;
  if (!url) return usage("PARITY_PG_URL is required.");
  if (!opts.database) return usage("--database is required.");
  let hmacKey: Buffer;
  try {
    hmacKey = readKeyFile(process.env.PARITY_HMAC_KEY_FILE);
  } catch {
    return usage("PARITY_HMAC_KEY_FILE must be a 0600 file of ≥ 64 hex characters.");
  }

  let sql;
  try {
    sql = await connectPg(url, {
      readOnly: true,
      applicationName: "migration-compare-parity",
    });
  } catch {
    process.stderr.write("parity-all-users: sql-error\n");
    return 1;
  }

  try {
    const source = { sql, database: opts.database };
    const side = postgresParitySide(source);

    if (opts.listLimit > 0) {
      const ids = await side.listUserIds(null, opts.listLimit);
      const ungatherable = await side.countUngatherableUsers();
      process.stdout.write(
        `${JSON.stringify({
          type: "list",
          backend: "postgres",
          count: ids.length,
          ungatherable,
          sections: PARITY_SECTIONS.length,
          users: ids.map((id) =>
            createHmac("sha256", hmacKey).update(id).digest("hex"),
          ),
        })}\n`,
      );
    }

    if (opts.user) {
      const gathered = await gatherForUserPostgres(source, opts.user);
      process.stdout.write(
        `${JSON.stringify({
          type: "gather",
          ...describePostgresGather(gathered, hmacKey),
          user_present: gathered.user_present,
        })}\n`,
      );
    }

    if (opts.listLimit === 0 && !opts.user) {
      return usage("pass --user and/or --list-limit.");
    }
    return 0;
  } catch (error) {
    const code =
      error instanceof Error && /^[A-Z_]+/.test(error.message)
        ? error.message.split(":")[0]
        : "UNEXPECTED_FAILURE";
    process.stderr.write(`parity-all-users: ${code}\n`);
    return 1;
  } finally {
    await sql.end();
  }
}

function parseArgs(argv: string[]): {
  database: string | null;
  user: string | null;
  listLimit: number;
} {
  let database: string | null = null;
  let user: string | null = null;
  let listLimit = 0;
  for (const arg of argv) {
    if (arg.startsWith("--database=")) database = arg.slice("--database=".length);
    else if (arg.startsWith("--user=")) user = arg.slice("--user=".length);
    else if (arg.startsWith("--list-limit=")) {
      listLimit = Number(arg.slice("--list-limit=".length));
      if (!Number.isSafeInteger(listLimit) || listLimit < 0) {
        throw new Error("USAGE");
      }
    } else if (arg === "--help" || arg === "-h") {
      /* handled above */
    } else {
      throw new Error("USAGE");
    }
  }
  return { database, user, listLimit };
}

function readKeyFile(path: string | undefined): Buffer {
  if (!path) throw new Error("USAGE");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new Error("USAGE");
    }
    const hex = readFileSync(fd, "utf8").trim();
    if (!/^[0-9a-fA-F]{64,}$/.test(hex)) {
      throw new Error("USAGE");
    }
    return Buffer.from(hex.slice(0, 64), "hex");
  } finally {
    closeSync(fd);
  }
}

function usage(message: string): number {
  process.stderr.write(`parity-all-users: ${message}\n${USAGE}\n`);
  return 2;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    process.stderr.write("parity-all-users: UNEXPECTED_FAILURE\n");
    process.exitCode = 1;
  });
