#!/usr/bin/env node
// Host node-pg CREATE TABLE as etl_loader, same loopback path as
// migration-loader load. Dress docker-exec probes can succeed while this
// session cannot. Reads PGHOST/PGPORT/PGDATABASE/PGUSER only. Prints the
// role name, a boolean, and SQLSTATE; never a URI, a row, or a server message.

import { createRequire } from "node:module";

const require = createRequire(
  new URL("../../apps/migration-loader/package.json", import.meta.url),
);
const pg = require("pg");

const host = process.env.PGHOST ?? "";
const database = process.env.PGDATABASE ?? "";
const user = process.env.PGUSER ?? "";
if (host === "" || database === "" || user === "") {
  console.error("pg18-etl-ddl-smoke: PGHOST PGDATABASE PGUSER are required");
  process.exit(2);
}

const client = new pg.Client({
  host,
  port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
  database,
  user,
  ssl: false,
  application_name: "migration-loader",
});

const TABLE = `CREATE TABLE "identity"."d4p_emitted_probe" (
  id text COLLATE "C" PRIMARY KEY CHECK (id ~ '^[0-9a-f]{24}$'),
  "metadata_ejson" json,
  "metadata" jsonb,
  "metadata_state" text CHECK ("metadata_state" IN ('missing', 'null', 'empty', 'value')),
  _null_present text[] NOT NULL DEFAULT '{}',
  _extra_bson bytea,
  _src_ts bigint,
  _migrated_at timestamptz(3)
);`;

try {
  await client.connect();
  const who = await client.query(
    "SELECT current_user::text AS u, has_schema_privilege(current_user, 'identity', 'CREATE')::text AS c",
  );
  const u = String(who.rows[0]?.u ?? "");
  const c = String(who.rows[0]?.c ?? "");
  if (u !== "etl_loader" || (c !== "t" && c !== "true")) {
    console.error(`pg18-etl-ddl-smoke: session expected etl_loader true got ${u} ${c}`);
    process.exit(1);
  }
  await client.query(TABLE);
  await client.query('DROP TABLE "identity"."d4p_emitted_probe"');
  await client.query(
    'CREATE TABLE "sync"."d4p_emitted_probe" (collection text NOT NULL, PRIMARY KEY (collection))',
  );
  await client.query('DROP TABLE "sync"."d4p_emitted_probe"');
  console.log("pg18-etl-ddl-smoke: etl_loader CREATE TABLE ok");
} catch (error) {
  const code = error && typeof error === "object" && "code" in error ? String(error.code) : "unknown";
  console.error(`pg18-etl-ddl-smoke: ${code}`);
  process.exit(1);
} finally {
  await client.end().catch(() => {});
}
