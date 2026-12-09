#!/usr/bin/env node
/**
 * #1525 TikTok Shop remediation — audit + clear clearable stuck reservations.
 *
 * Default --apply clears only wrong B2B offer 4896. CPS offer 5005 needs
 * `--include-cps-5005`. Mutations go through Admin API, never Mongo writes.
 *
 * Required env (never paste values in chat):
 *   MONGO_URI (default DATA_STORE=mongo) or POSTGRES_URL (with DATA_STORE=postgres)
 *   GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT
 *     (the API refuses direct password sign-in since #4065, so an email and
 *     password cannot be used here)
 *   --apply also requires:
 *     CONFIRM_TIKTOK_SHOP_1525_CLEAR=tiktok-shop-1525-clear
 *     API_URL (no production default)
 *
 * Usage:
 *   npm run remediate:tiktok-shop-1525
 *   CONFIRM_TIKTOK_SHOP_1525_CLEAR=tiktok-shop-1525-clear API_URL='https://api.gogocash.co' \
 *     npm run remediate:tiktok-shop-1525 -- --apply
 */
"use strict";

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

import {
  CONFIRM_APPLY_VALUE,
  TiktokShop1525Error,
  filterClearableRows,
  parseRemediateArgs,
  redactSecrets,
  requireAdminCredentialsForApply,
  requireApplyConfirmation,
  requireClearBatchSize,
  requireStuckRows,
  resolveAdminToken,
  resolveApiUrl,
  resolveDataStore,
  validatePostgresUrl,
} from "./tiktok-shop-1525-lib.mjs";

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
    process.stderr.write(
      redactSecrets(result.stderr || result.stdout || "", process.env),
    );
    process.exit(result.status ?? 1);
  }
  return result.stdout;
}

const FETCH_TIMEOUT_MS = 30_000;

function fetchInit(init) {
  return {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  };
}

async function fetchStuckRows(token, apiUrl) {
  const res = await fetch(
    `${apiUrl}/admin/affiliate/stuck-reservations`,
    fetchInit({ headers: { authorization: `Bearer ${token}` } }),
  );
  if (!res.ok) {
    throw new TiktokShop1525Error(
      "STUCK_LIST_FAILED",
      `GET stuck-reservations failed (${res.status}).`,
    );
  }
  return requireStuckRows(await res.json());
}

async function clearReservations(token, apiUrl, reservationIds) {
  const res = await fetch(
    `${apiUrl}/admin/affiliate/stuck-reservations/clear`,
    fetchInit({
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ reservation_ids: reservationIds }),
    }),
  );
  if (!res.ok) {
    throw new TiktokShop1525Error(
      "STUCK_CLEAR_FAILED",
      `POST stuck-reservations/clear failed (${res.status}).`,
    );
  }
  return res.json();
}

async function main() {
  const args = parseRemediateArgs(process.argv.slice(2));
  if (args.apply) {
    requireApplyConfirmation(process.env);
    resolveApiUrl(process.env, { apply: true });
    requireAdminCredentialsForApply(process.env);
  }

  const dataStore = resolveDataStore(process.env);
  if (dataStore === "postgres") {
    if (!process.env.POSTGRES_URL?.trim()) {
      console.error("POSTGRES_URL is required.");
      process.exitCode = 1;
      return;
    }
    validatePostgresUrl(process.env.POSTGRES_URL);
  } else if (!process.env.MONGO_URI?.trim()) {
    console.error("MONGO_URI is required.");
    process.exitCode = 1;
    return;
  }

  const apiUrl = resolveApiUrl(process.env, { apply: args.apply });
  const auditOut = runAudit(args.json);

  const tokenResult = await resolveAdminToken({
    env: process.env,
    apiUrl,
    fetchImpl: fetch,
  });

  if (args.apply && !tokenResult.token) {
    throw new TiktokShop1525Error(
      "ADMIN_CREDENTIALS_REQUIRED",
      "--apply requires GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT.",
    );
  }

  if (args.json) {
    const audit = JSON.parse(auditOut);
    if (!tokenResult.token) {
      audit.admin = {
        status: "skipped",
        reason: "No GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT",
      };
      console.log(JSON.stringify(audit, null, 2));
      return;
    }

    const rows = await fetchStuckRows(tokenResult.token, apiUrl);
    const tiktokClearable = filterClearableRows(rows, args.clearOfferIds);
    audit.admin = {
      stuck_total: rows.length,
      clear_offer_ids: args.clearOfferIds,
      tiktok_clearable: tiktokClearable.map((row) => ({
        reservation_id: row.reservation_id,
        offer_id: row.offer_id,
        merchant_id: row.merchant_id,
        stuck_for_hours: row.stuck_for_hours,
      })),
      apply: args.apply,
    };

    if (args.apply && tiktokClearable.length > 0) {
      audit.clear_result = await clearReservations(
        tokenResult.token,
        apiUrl,
        requireClearBatchSize(
          tiktokClearable.map((row) => row.reservation_id),
        ),
      );
    }

    console.log(JSON.stringify(audit, null, 2));
    return;
  }

  console.log(auditOut);
  console.log("\n=== Admin stuck-reservation clear ===\n");

  if (!tokenResult.token) {
    console.log("Skipped: set GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT.");
    return;
  }

  const rows = await fetchStuckRows(tokenResult.token, apiUrl);
  const tiktokClearable = filterClearableRows(rows, args.clearOfferIds);

  console.log(`Stuck rows (all offers): ${rows.length}`);
  console.log(
    `TikTok clearable (offer_ids ${args.clearOfferIds.join(",")}): ${tiktokClearable.length}`,
  );
  for (const row of tiktokClearable) {
    console.log(
      `  - ${row.reservation_id} offer=${row.offer_id} stuck=${row.stuck_for_hours}h`,
    );
  }

  if (!args.apply) {
    console.log(
      `\nDry-run only. Re-run with --apply and CONFIRM_TIKTOK_SHOP_1525_CLEAR=${CONFIRM_APPLY_VALUE} to clear the rows above.`,
    );
    return;
  }

  if (tiktokClearable.length === 0) {
    console.log("\nNothing to clear.");
    return;
  }

  const result = await clearReservations(
    tokenResult.token,
    apiUrl,
    requireClearBatchSize(tiktokClearable.map((row) => row.reservation_id)),
  );
  console.log("\nClear result:");
  console.log(JSON.stringify(result, null, 2));
}

function isDirectExecution() {
  return (
    Boolean(process.argv[1]) &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  main().catch((error) => {
    const message =
      error instanceof Error ? error.message : "TikTok Shop #1525 failed.";
    console.error(redactSecrets(message, process.env));
    process.exitCode = 1;
  });
}
