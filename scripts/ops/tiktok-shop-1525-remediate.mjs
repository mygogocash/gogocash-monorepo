#!/usr/bin/env node
/**
 * #1525 TikTok Shop remediation — audit + clear clearable stuck reservations.
 *
 * Requires production secrets in the environment (never paste values in chat):
 *   MONGO_URI                          — production Mongo (read for audit; write for catalogue ops later)
 *   GOGOCASH_ADMIN_ACCESS_TOKEN        — superadmin bearer (or ADMIN_JWT)
 *   ADMIN_EMAIL + ADMIN_PASSWORD       — optional fallback if no token
 *
 * Usage:
 *   npm run remediate:tiktok-shop-1525              # dry-run (audit + list clearable)
 *   npm run remediate:tiktok-shop-1525 -- --apply   # clear clearable rows via Admin API
 *   npm run remediate:tiktok-shop-1525 -- --json
 */
"use strict";

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const API_URL = (process.env.API_URL ?? "https://api.gogocash.co").replace(
  /\/$/,
  "",
);
const TIKTOK_OFFER_IDS = new Set([4896, 5005]);

function parseArgs(argv) {
  return {
    apply: argv.includes("--apply"),
    json: argv.includes("--json"),
  };
}

function adminTokenFromEnv() {
  const direct =
    process.env.GOGOCASH_ADMIN_ACCESS_TOKEN?.trim() ||
    process.env.ADMIN_JWT?.trim();
  if (direct) return direct;
  return null;
}

async function loginForToken() {
  const email = process.env.ADMIN_EMAIL?.trim();
  const password = process.env.ADMIN_PASSWORD?.trim();
  if (!email || !password) return null;

  const res = await fetch(`${API_URL}/admin/session/native/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) return null;
  const body = await res.json();
  return typeof body?.token === "string" ? body.token : null;
}

async function resolveAdminToken() {
  const fromEnv = adminTokenFromEnv();
  if (fromEnv) return fromEnv;
  return loginForToken();
}

async function fetchStuckRows(token) {
  const res = await fetch(`${API_URL}/admin/affiliate/stuck-reservations`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `GET stuck-reservations failed (${res.status}): ${text.slice(0, 200)}`,
    );
  }
  const body = await res.json();
  return Array.isArray(body?.rows) ? body.rows : [];
}

async function clearReservations(token, reservationIds) {
  const res = await fetch(
    `${API_URL}/admin/affiliate/stuck-reservations/clear`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ reservation_ids: reservationIds }),
    },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `POST stuck-reservations/clear failed (${res.status}): ${text.slice(0, 200)}`,
    );
  }
  return res.json();
}

function runAudit(json) {
  const script = join(
    dirname(fileURLToPath(import.meta.url)),
    "tiktok-shop-1525-audit.mjs",
  );
  const args = json ? ["--json"] : [];
  const result = spawnSync(process.execPath, [script, ...args], {
    env: process.env,
    encoding: "utf8",
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout || "");
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

async function main() {
  const { apply, json } = parseArgs(process.argv.slice(2));

  if (!process.env.MONGO_URI?.trim()) {
    console.error("MONGO_URI is required.");
    process.exit(1);
  }

  const auditOut = runAudit(json);
  if (json) {
    const audit = JSON.parse(auditOut);
    const token = await resolveAdminToken();
    if (!token) {
      audit.admin = {
        status: "skipped",
        reason:
          "No GOGOCASH_ADMIN_ACCESS_TOKEN, ADMIN_JWT, or ADMIN_EMAIL/PASSWORD",
      };
      console.log(JSON.stringify(audit, null, 2));
      return;
    }

    const rows = await fetchStuckRows(token);
    const tiktokClearable = rows.filter(
      (row) =>
        row.clearable === true &&
        (TIKTOK_OFFER_IDS.has(row.offer_id) ||
          row.offer_id === 4896 ||
          row.offer_id === 5005),
    );
    audit.admin = {
      stuck_total: rows.length,
      tiktok_clearable: tiktokClearable.map((row) => ({
        reservation_id: row.reservation_id,
        offer_id: row.offer_id,
        merchant_id: row.merchant_id,
        stuck_for_hours: row.stuck_for_hours,
      })),
      apply,
    };

    if (apply && tiktokClearable.length > 0) {
      audit.clear_result = await clearReservations(
        token,
        tiktokClearable.map((row) => row.reservation_id),
      );
    }

    console.log(JSON.stringify(audit, null, 2));
    return;
  }

  console.log(auditOut);
  console.log("\n=== Admin stuck-reservation clear ===\n");

  const token = await resolveAdminToken();
  if (!token) {
    console.log(
      "Skipped: set GOGOCASH_ADMIN_ACCESS_TOKEN (or ADMIN_JWT), or ADMIN_EMAIL + ADMIN_PASSWORD.",
    );
    return;
  }

  const rows = await fetchStuckRows(token);
  const tiktokClearable = rows.filter(
    (row) => row.clearable === true && TIKTOK_OFFER_IDS.has(row.offer_id),
  );

  console.log(`Stuck rows (all offers): ${rows.length}`);
  console.log(`TikTok clearable: ${tiktokClearable.length}`);
  for (const row of tiktokClearable) {
    console.log(
      `  - ${row.reservation_id} offer=${row.offer_id} stuck=${row.stuck_for_hours}h`,
    );
  }

  if (!apply) {
    console.log(
      "\nDry-run only. Re-run with --apply to clear the rows above.",
    );
    return;
  }

  if (tiktokClearable.length === 0) {
    console.log("\nNothing to clear.");
    return;
  }

  const result = await clearReservations(
    token,
    tiktokClearable.map((row) => row.reservation_id),
  );
  console.log("\nClear result:");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
