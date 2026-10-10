#!/usr/bin/env node
// Connects pg@8.23.1 to a throwaway Postgres and asserts server_version 18.6.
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
if (pgVersion !== "8.23.1") {
  console.error(`pg18-driver-smoke: expected pg@8.23.1, got ${pgVersion}`);
  process.exit(1);
}

// Bounded connect retry: host-published 5432 can briefly refuse after the
// in-container pg_isready already passed. Assertions below still run once.
const connectAttempts = 15;
const connectDelayMs = 1000;
let client = null;
let lastConnectError = null;
for (let attempt = 1; attempt <= connectAttempts; attempt += 1) {
  const next = new pg.Client({ connectionString: url });
  try {
    await next.connect();
    client = next;
    if (attempt > 1) {
      console.log(`pg18-driver-smoke: connected on attempt ${attempt}`);
    }
    break;
  } catch (error) {
    lastConnectError = error;
    await next.end().catch(() => {});
    if (attempt === connectAttempts) break;
    await new Promise((resolve) => setTimeout(resolve, connectDelayMs));
  }
}
if (client === null) {
  const detail =
    lastConnectError instanceof Error
      ? lastConnectError.message
      : String(lastConnectError ?? "unknown");
  console.error(`pg18-driver-smoke: connect failed after ${connectAttempts} attempts: ${detail}`);
  process.exit(1);
}

try {
  const { rows } = await client.query(
    "SELECT current_setting('server_version') AS v",
  );
  const v = String(rows[0]?.v ?? "");
  if (!v.startsWith("18.6")) {
    console.error(`pg18-driver-smoke: expected server_version 18.6, got ${v}`);
    process.exit(1);
  }
  console.log("pg@8.23.1 connected; server_version starts with 18.6");
} finally {
  await client.end().catch(() => {});
}
