#!/usr/bin/env node
// Connects pg@8.22.0 to a throwaway Postgres and asserts server_version 18.6.
// Used by .depot/workflows/pg18-proof.yml. Reads PG18_PROOF_URL only; never
// prints the URL. Resolves `pg` through @gogocash/migration-loader so this
// file is not copied into the loader image.

import { createRequire } from "node:module";

const require = createRequire(
  new URL("../../apps/migration-loader/package.json", import.meta.url),
);
const pg = require("pg");
const { version: pgVersion } = require("pg/package.json");

const url = process.env.PG18_PROOF_URL;
if (typeof url !== "string" || url.length === 0) {
  console.error("pg18-driver-smoke: PG18_PROOF_URL is required");
  process.exit(2);
}
if (pgVersion !== "8.22.0") {
  console.error(`pg18-driver-smoke: expected pg@8.22.0, got ${pgVersion}`);
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
  const { rows } = await client.query(
    "SELECT current_setting('server_version') AS v",
  );
  const v = String(rows[0]?.v ?? "");
  if (!v.startsWith("18.6")) {
    console.error(`pg18-driver-smoke: expected server_version 18.6, got ${v}`);
    process.exit(1);
  }
  console.log("pg@8.22.0 connected; server_version starts with 18.6");
} finally {
  await client.end().catch(() => {});
}
