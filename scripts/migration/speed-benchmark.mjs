#!/usr/bin/env node
/**
 * Neon S3.8 (#6432): top API query-pattern speed benchmark across MongoDB 8.3.7
 * and PostgreSQL 19.0 (with migrations 0001..0061 applied).
 *
 * Security & operational invariants:
 * - Zero DB connections and zero subprocesses during `--dry-run`.
 * - Never logs URIs, passwords, or PII.
 * - Uses `spawn`/`spawnSync` arg arrays only (zero shell string interpolation).
 * - Validates SQL schema identifiers strictly against `/^[a-z][a-z0-9_]{1,40}$/`.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  PINNED_MONGOD_SHA256,
  buildPathFor,
  ensureMongod,
  startReplicaSet,
  stopReplicaSet,
} from "../mongo-test-replset.mjs";
import { loadDrivers } from "./mongo-to-pg-copy.mjs";
import { startThrowawayPg19 } from "./stage3-rehearsal.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const DEFAULT_LIMITS_PATH = path.join(HERE, "speed-limits.json");
const DEFAULT_SCHEMA = "public";
const MAX_BENCH_MIGRATION = 61;
const SQL_IDENTIFIER_RE = /^[a-z][a-z0-9_]{1,40}$/;
const FORBIDDEN_CLI_URI_RE =
  /(?:mongodb(?:\+srv)?:\/\/|postgres(?:ql)?:\/\/|^--?(?:mongo-uri|pg-uri|uri)(?:=|$))/i;

const SCALE_PRESETS = Object.freeze({
  real: Object.freeze({
    users: 760,
    brands: 60,
    offers: 262,
    conversions: 47_696,
    points: 16_891,
    withdraws: 96,
    walletAdjustments: 120,
    chromeCells: 18,
    defaultIterations: 50,
    warmupIterations: 5,
  }),
  smoke: Object.freeze({
    users: 32,
    brands: 8,
    offers: 16,
    conversions: 1_900,
    points: 675,
    withdraws: 12,
    walletAdjustments: 24,
    chromeCells: 12,
    defaultIterations: 20,
    warmupIterations: 3,
  }),
});

export function assertSqlIdentifier(identifier) {
  const value = String(identifier ?? "");
  if (!SQL_IDENTIFIER_RE.test(value)) {
    throw new Error(`InvalidSqlIdentifier: ${value}`);
  }
  return value;
}

function redactSensitiveText(text) {
  return String(text ?? "")
    .replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "<redacted-mongo-uri>")
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "<redacted-pg-uri>");
}

function hexId(prefixHex, n) {
  const cleanPrefix = prefixHex.toLowerCase().replace(/[^0-9a-f]/g, "");
  const suffix = n.toString(16).padStart(24 - cleanPrefix.length, "0");
  return `${cleanPrefix}${suffix}`.slice(0, 24);
}

function roundMs(value) {
  return Math.round(value * 1000) / 1000;
}

/**
 * Computes min, mean, p50, p95, p99, max (in ms) from numeric latency samples.
 */
export function computePercentiles(samplesMs) {
  if (!Array.isArray(samplesMs) || samplesMs.length === 0) {
    throw new Error("EmptySamples: latency samples must be non-empty");
  }
  const sorted = samplesMs.map((v) => Number(v));
  for (const val of sorted) {
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(
        "NonFiniteSample: every latency sample must be finite >= 0",
      );
    }
  }
  sorted.sort((a, b) => a - b);

  const percentile = (p) => {
    const rank = Math.ceil((p / 100) * sorted.length) - 1;
    const idx = Math.max(0, Math.min(sorted.length - 1, rank));
    return roundMs(sorted[idx]);
  };
  const total = sorted.reduce((acc, v) => acc + v, 0);

  return {
    count: sorted.length,
    minMs: roundMs(sorted[0]),
    meanMs: roundMs(total / sorted.length),
    p50Ms: percentile(50),
    p95Ms: percentile(95),
    p99Ms: percentile(99),
    maxMs: roundMs(sorted[sorted.length - 1]),
  };
}

/**
 * Evaluates measured MongoDB + Postgres latencies against stored limits.
 */
export function evaluateSpeedLimits(routeResults, limitsConfig) {
  const routesMap = new Map(
    (Array.isArray(routeResults) ? routeResults : []).map((r) => [r.id, r]),
  );
  const violations = [];
  const configuredRoutes = limitsConfig?.routes ?? {};

  for (const [routeId, limit] of Object.entries(configuredRoutes)) {
    const measured = routesMap.get(routeId);
    if (!measured) {
      violations.push({
        routeId,
        store: "all",
        metric: "missing",
        measuredMs: Number.POSITIVE_INFINITY,
        limitMs: 0,
      });
      continue;
    }

    for (const store of ["postgres", "mongo"]) {
      const stats = measured[store];
      if (!stats) {
        violations.push({
          routeId,
          store,
          metric: "missing",
          measuredMs: Number.POSITIVE_INFINITY,
          limitMs: 0,
        });
        continue;
      }
      for (const metric of ["p50Ms", "p95Ms", "p99Ms"]) {
        const limitVal = limit[metric];
        const actualVal = stats[metric];
        if (typeof limitVal === "number" && actualVal > limitVal) {
          violations.push({
            routeId,
            store,
            metric,
            measuredMs: roundMs(actualVal),
            limitMs: limitVal,
          });
        }
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Parses CLI flags while refusing any URI/secret CLI argument.
 */
export function parseBenchmarkArgs(argv = []) {
  let dryRun = false;
  let selfContained = false;
  let scale = "smoke";
  let iterations;
  let limitsPath = DEFAULT_LIMITS_PATH;
  let json = false;

  for (const raw of argv) {
    const arg = String(raw);
    if (FORBIDDEN_CLI_URI_RE.test(arg)) {
      throw new Error(
        "UriArgument: URIs and secrets must never be passed on CLI",
      );
    }
    if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--self-contained") {
      selfContained = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg.startsWith("--scale=")) {
      scale = arg.slice("--scale=".length);
      if (scale !== "smoke" && scale !== "real") {
        throw new Error(`InvalidScale: expected smoke|real, got ${scale}`);
      }
    } else if (arg.startsWith("--iterations=")) {
      const val = Number(arg.slice("--iterations=".length));
      if (!Number.isInteger(val) || val < 1 || val > 500) {
        throw new Error(`InvalidIterations: expected 1..500, got ${arg}`);
      }
      iterations = val;
    } else if (arg.startsWith("--limits=")) {
      limitsPath = path.resolve(arg.slice("--limits=".length));
    } else {
      throw new Error(`UnknownFlag: ${arg}`);
    }
  }

  return {
    dryRun,
    selfContained,
    scale,
    iterations,
    limitsPath,
    json,
  };
}

function loadLimits(limitsPath = DEFAULT_LIMITS_PATH) {
  return JSON.parse(readFileSync(limitsPath, "utf8"));
}

/**
 * Recursively collects PostgreSQL EXPLAIN (FORMAT JSON) scan node summaries.
 */
export function extractPlanScanTypes(planRoot) {
  const scans = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    const nodeType = String(node["Node Type"] ?? "");
    if (nodeType.includes("Scan")) {
      const idx = node["Index Name"] ? `(${node["Index Name"]})` : "";
      const rel = node["Relation Name"] ? ` on ${node["Relation Name"]}` : "";
      scans.push(`${nodeType}${rel}${idx}`);
    }
    if (Array.isArray(node.Plans)) {
      for (const child of node.Plans) walk(child);
    }
  };
  walk(planRoot?.Plan ?? planRoot);
  return scans.length > 0 ? scans : ["Result"];
}

function buildRouteSpecs(target) {
  const { userId, brandId, market, country, convStatus } = target;
  return [
    {
      id: "app_chrome_home_read",
      label: "GET /app-chrome (home read)",
      mongoRun: (db) =>
        db
          .collection("market_app_chrome")
          .find({ market })
          .sort({ slot: 1 })
          .toArray(),
      pgSql: `SELECT slot, destination, badge FROM market_app_chrome WHERE market = $1 ORDER BY slot`,
      pgParams: [market],
    },
    {
      id: "offer_catalog_list_filter",
      label: "GET /offers (catalog list/filter)",
      mongoRun: (db) =>
        db
          .collection("offers")
          .find({ default_country: country, disabled: { $ne: true } })
          .sort({ extra_store_sort: -1, _id: -1 })
          .limit(40)
          .toArray(),
      pgSql: `SELECT id, offer_id, offer_name, brand_id, extra_store_sort
              FROM offers
              WHERE default_country = $1 AND disabled IS NOT TRUE
              ORDER BY extra_store_sort DESC NULLS LAST, id DESC
              LIMIT 40`,
      pgParams: [country],
    },
    {
      id: "brand_offers_detail",
      label: "GET /brands/:id (brand + offers detail)",
      mongoRun: async (db) => {
        const [brand, offers] = await Promise.all([
          db.collection("brands").findOne({ _id: target.brandOid }),
          db
            .collection("offers")
            .find({ brand_id: target.brandOid, disabled: { $ne: true } })
            .limit(40)
            .toArray(),
        ]);
        return { brand, offers };
      },
      pgSql: `SELECT b.id AS brand_row_id, b.brand_name, b.brand_slug,
                     o.id AS offer_row_id, o.offer_name
              FROM brands b
              LEFT JOIN offers o
                ON o.brand_id = b.id AND o.disabled IS NOT TRUE
              WHERE b.id = $1
              LIMIT 40`,
      pgParams: [brandId],
    },
    {
      id: "user_wallet_summary",
      label: "GET /withdraw/check (user wallet summary)",
      mongoRun: async (db) => {
        const [user, convGroups, withdrawGroups, adjGroups] = await Promise.all(
          [
            db
              .collection("users")
              .findOne(
                { _id: target.userOid },
                { projection: { _id: 1, market: 1, wallet_frozen: 1 } },
              ),
            db
              .collection("conversions")
              .aggregate([
                { $match: { user_id: target.userOid } },
                {
                  $group: {
                    _id: "$conversion_status",
                    count: { $sum: 1 },
                    total: { $sum: { $toDouble: "$payout" } },
                  },
                },
              ])
              .toArray(),
            db
              .collection("withdraws")
              .aggregate([
                { $match: { user_id: target.userOid } },
                {
                  $group: {
                    _id: "$status",
                    count: { $sum: 1 },
                    total: { $sum: { $toDouble: "$amount_total" } },
                  },
                },
              ])
              .toArray(),
            db
              .collection("wallet_adjustments")
              .aggregate([
                { $match: { user_id: target.userOid } },
                {
                  $group: {
                    _id: "$type",
                    count: { $sum: 1 },
                    total: { $sum: { $toDouble: "$amount" } },
                  },
                },
              ])
              .toArray(),
          ],
        );
        return { user, convGroups, withdrawGroups, adjGroups };
      },
      pgSql: `WITH u AS (
                SELECT id, market, wallet_frozen FROM users WHERE id = $1
              ),
              c AS (
                SELECT conversion_status, count(*)::int AS cnt, COALESCE(sum(payout), 0) AS total
                FROM conversions WHERE user_id = $1 GROUP BY conversion_status
              ),
              w AS (
                SELECT status, count(*)::int AS cnt, COALESCE(sum(amount_total), 0) AS total
                FROM withdraws WHERE user_id = $1 GROUP BY status
              ),
              wa AS (
                SELECT type, count(*)::int AS cnt, COALESCE(sum(amount), 0) AS total
                FROM wallet_adjustments WHERE user_id = $1 GROUP BY type
              )
              SELECT
                (SELECT row_to_json(u) FROM u) AS user_row,
                COALESCE((SELECT json_agg(c) FROM c), '[]'::json) AS convs,
                COALESCE((SELECT json_agg(w) FROM w), '[]'::json) AS withdraws,
                COALESCE((SELECT json_agg(wa) FROM wa), '[]'::json) AS adjustments`,
      pgParams: [userId],
    },
    {
      id: "conversions_by_user_status",
      label: "GET /conversions (by user + status)",
      mongoRun: (db) =>
        db
          .collection("conversions")
          .find({ user_id: target.userOid, conversion_status: convStatus })
          .sort({ createdAt: -1 })
          .limit(50)
          .toArray(),
      pgSql: `SELECT id, conversion_id, offer_name, conversion_status, payout, created_at
              FROM conversions
              WHERE user_id = $1 AND conversion_status = $2
              ORDER BY created_at DESC
              LIMIT 50`,
      pgParams: [userId, convStatus],
    },
    {
      id: "withdraws_by_user",
      label: "GET /withdraw (history by user)",
      mongoRun: (db) =>
        db
          .collection("withdraws")
          .find({ user_id: target.userOid })
          .sort({ createdAt: -1 })
          .limit(25)
          .toArray(),
      pgSql: `SELECT id, status, method, amount_total, amount_net, currency, created_at
              FROM withdraws
              WHERE user_id = $1
              ORDER BY created_at DESC
              LIMIT 25`,
      pgParams: [userId],
    },
    {
      id: "point_ledger_sum_list",
      label: "GET /point (ledger sum + recent list)",
      mongoRun: async (db) => {
        const [totals, recent] = await Promise.all([
          db
            .collection("points")
            .aggregate([
              { $match: { user_id: target.userOid } },
              { $group: { _id: null, total: { $sum: "$point" } } },
            ])
            .toArray(),
          db
            .collection("points")
            .find({ user_id: target.userOid })
            .sort({ createdAt: -1 })
            .limit(30)
            .toArray(),
        ]);
        return { totals, recent };
      },
      pgSql: `WITH total AS (
                SELECT COALESCE(sum(point), 0) AS total_points
                FROM points
                WHERE user_id = $1
                  AND point <> 'Infinity'::double precision
                  AND point <> '-Infinity'::double precision
                  AND point <> 'NaN'::double precision
              ),
              recent AS (
                SELECT id, point, type, action, created_at
                FROM points
                WHERE user_id = $1
                ORDER BY created_at DESC
                LIMIT 30
              )
              SELECT
                (SELECT total_points FROM total) AS total_points,
                COALESCE((SELECT json_agg(recent) FROM recent), '[]'::json) AS recent_rows`,
      pgParams: [userId],
    },
    {
      id: "admin_pending_offers_queue",
      label: "GET /admin/offers?status=pending (queue)",
      mongoRun: (db) =>
        db
          .collection("offers")
          .find({ status: "pending" })
          .sort({ datetime_created: -1 })
          .limit(50)
          .toArray(),
      pgSql: `SELECT id, offer_id, offer_name, status, datetime_created
              FROM offers
              WHERE status = 'pending'
              ORDER BY datetime_created DESC NULLS LAST
              LIMIT 50`,
      pgParams: [],
    },
  ];
}

async function seedDatasets(mongoDb, pgPool, schema, preset, drivers) {
  assertSqlIdentifier(schema);
  const { ObjectId, Decimal128 } = drivers.mongodb;
  const baseTs = Date.parse("2026-10-01T00:00:00.000Z");
  const countries = ["TH", "VN", "MY"];
  const convStatuses = ["approved", "pending", "rejected"];
  const withdrawStatuses = ["paid", "pending", "approved", "rejected"];

  const pgClient = await pgPool.connect();
  try {
    await pgClient.query(`SET search_path TO "${schema}"`);

    // 1. market_app_chrome
    const chromeDocs = [];
    const chromeMarket = [];
    const chromeSlot = [];
    const chromeDest = [];
    const chromeBadge = [];
    const chromeAt = [];
    const chromeBy = [];
    const slots = ["home", "explore", "deals", "quest", "wallet", "profile"];
    for (let i = 0; i < preset.chromeCells; i += 1) {
      const m = countries[i % countries.length];
      const s = slots[Math.floor(i / countries.length) % slots.length];
      const dest = `/${s}`;
      const badge = i % 3 === 0 ? "new" : null;
      const updatedAt = new Date(baseTs + i * 60_000);
      chromeDocs.push({
        market: m,
        slot: s,
        destination: dest,
        ...(badge ? { badge } : {}),
        updatedAt,
        updatedBy: "seed:app-chrome",
      });
      chromeMarket.push(m);
      chromeSlot.push(s);
      chromeDest.push(dest);
      chromeBadge.push(badge);
      chromeAt.push(updatedAt.toISOString());
      chromeBy.push("seed:app-chrome");
    }
    await mongoDb
      .collection("market_app_chrome")
      .insertMany(chromeDocs, { ordered: false });
    await pgClient.query(
      `INSERT INTO market_app_chrome (market, slot, destination, badge, updated_at, updated_by)
       SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::text[])`,
      [chromeMarket, chromeSlot, chromeDest, chromeBadge, chromeAt, chromeBy],
    );

    // 2. users
    const userIds = [];
    const userOids = [];
    const userDocs = [];
    const uId = [];
    const uFb = [];
    const uMarket = [];
    const uCountry = [];
    const uCreated = [];
    for (let i = 0; i < preset.users; i += 1) {
      const id = hexId("a100", i + 1);
      const oid = new ObjectId(id);
      const m = countries[i % countries.length];
      const createdAt = new Date(baseTs + i * 1_000);
      userIds.push(id);
      userOids.push(oid);
      userDocs.push({
        _id: oid,
        id_firebase: `fb_${id}`,
        market: m,
        country: m,
        wallet_frozen: false,
        createdAt,
      });
      uId.push(id);
      uFb.push(`fb_${id}`);
      uMarket.push(m);
      uCountry.push(m);
      uCreated.push(createdAt.toISOString());
    }
    await mongoDb.collection("users").insertMany(userDocs, { ordered: false });
    await pgClient.query(
      `INSERT INTO users (id, id_firebase, market, country, wallet_frozen, created_at)
       SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], array_fill(false, ARRAY[$5::int]), $6::timestamptz[])`,
      [uId, uFb, uMarket, uCountry, preset.users, uCreated],
    );

    // 3. brands
    const brandIds = [];
    const brandOids = [];
    const brandDocs = [];
    const bId = [];
    const bName = [];
    const bSlug = [];
    const bCountry = [];
    for (let i = 0; i < preset.brands; i += 1) {
      const id = hexId("b200", i + 1);
      const oid = new ObjectId(id);
      const c = countries[i % countries.length];
      brandIds.push(id);
      brandOids.push(oid);
      brandDocs.push({
        _id: oid,
        brand_name: `Brand ${i + 1}`,
        brand_slug: `brand-${i + 1}`,
        default_country: c,
        disabled: false,
        createdAt: new Date(baseTs),
      });
      bId.push(id);
      bName.push(`Brand ${i + 1}`);
      bSlug.push(`brand-${i + 1}`);
      bCountry.push(c);
    }
    await mongoDb
      .collection("brands")
      .insertMany(brandDocs, { ordered: false });
    await pgClient.query(
      `INSERT INTO brands (id, brand_name, brand_slug, default_country, disabled)
       SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], array_fill(false, ARRAY[$5::int]))`,
      [bId, bName, bSlug, bCountry, preset.brands],
    );

    // 4. offers
    const offerDocs = [];
    const oId = [];
    const oOfferId = [];
    const oBrandId = [];
    const oName = [];
    const oCountry = [];
    const oDisabled = [];
    const oStatus = [];
    const oSort = [];
    const oCreated = [];
    for (let i = 0; i < preset.offers; i += 1) {
      const id = hexId("c300", i + 1);
      const brandIdx = i % preset.brands;
      const c = countries[i % countries.length];
      const disabled = i % 10 === 9;
      const status = i % 7 === 0 ? "pending" : "approved";
      const created = new Date(baseTs + i * 5_000);
      offerDocs.push({
        _id: new ObjectId(id),
        offer_id: 10_000 + i + 1,
        brand_id: brandOids[brandIdx],
        offer_name: `Offer ${i + 1}`,
        default_country: c,
        disabled,
        status,
        extra_store_sort: preset.offers - i,
        datetime_created: created,
      });
      oId.push(id);
      oOfferId.push(10_000 + i + 1);
      oBrandId.push(brandIds[brandIdx]);
      oName.push(`Offer ${i + 1}`);
      oCountry.push(c);
      oDisabled.push(disabled);
      oStatus.push(status);
      oSort.push(preset.offers - i);
      oCreated.push(created.toISOString());
    }
    await mongoDb
      .collection("offers")
      .insertMany(offerDocs, { ordered: false });
    await pgClient.query(
      `INSERT INTO offers (id, offer_id, brand_id, offer_name, default_country, disabled, status, extra_store_sort, datetime_created)
       SELECT * FROM UNNEST($1::text[], $2::bigint[], $3::text[], $4::text[], $5::text[], $6::boolean[], $7::text[], $8::int[], $9::timestamptz[])`,
      [
        oId,
        oOfferId,
        oBrandId,
        oName,
        oCountry,
        oDisabled,
        oStatus,
        oSort,
        oCreated,
      ],
    );

    // 5. conversions (batched by 5,000)
    const BATCH = 5_000;
    const hotConvFloor = Math.min(120, Math.floor(preset.conversions * 0.05));
    for (let offset = 0; offset < preset.conversions; offset += BATCH) {
      const end = Math.min(offset + BATCH, preset.conversions);
      const docs = [];
      const cId = [];
      const cConvId = [];
      const cOfferId = [];
      const cOfferName = [];
      const cMerchantId = [];
      const cUserId = [];
      const cStatus = [];
      const cDt = [];
      const cCurr = [];
      const cSale = [];
      const cPayout = [];
      const cCreated = [];

      for (let i = offset; i < end; i += 1) {
        const id = hexId("d400", i + 1);
        const uIdx = i < hotConvFloor ? 0 : i % preset.users;
        const status = convStatuses[i % convStatuses.length];
        const ts = new Date(baseTs + i * 1_000);
        docs.push({
          _id: new ObjectId(id),
          conversion_id: i + 1,
          offer_id: 10_001 + (i % preset.offers),
          offer_name: `Offer ${(i % preset.offers) + 1}`,
          merchant_id: 100 + (i % preset.brands),
          user_id: userOids[uIdx],
          conversion_status: status,
          datetime_conversion: ts,
          currency: "THB",
          sale_amount: Decimal128.fromString("250.00"),
          payout: Decimal128.fromString("12.50"),
          createdAt: ts,
        });
        cId.push(id);
        cConvId.push(i + 1);
        cOfferId.push(10_001 + (i % preset.offers));
        cOfferName.push(`Offer ${(i % preset.offers) + 1}`);
        cMerchantId.push(100 + (i % preset.brands));
        cUserId.push(userIds[uIdx]);
        cStatus.push(status);
        cDt.push(ts.toISOString());
        cCurr.push("THB");
        cSale.push("250.00");
        cPayout.push("12.50");
        cCreated.push(ts.toISOString());
      }

      await mongoDb
        .collection("conversions")
        .insertMany(docs, { ordered: false });
      await pgClient.query(
        `INSERT INTO conversions
           (id, conversion_id, offer_id, offer_name, merchant_id, user_id, conversion_status, datetime_conversion, currency, sale_amount, payout, created_at)
         SELECT id, cid, oid, oname, mid, uid, cstatus, dt, curr, sale::exact_decimal, payout::exact_decimal, cat
         FROM UNNEST($1::text[], $2::bigint[], $3::bigint[], $4::text[], $5::bigint[], $6::text[], $7::text[], $8::timestamptz[], $9::text[], $10::text[], $11::text[], $12::timestamptz[])
           AS t(id, cid, oid, oname, mid, uid, cstatus, dt, curr, sale, payout, cat)`,
        [
          cId,
          cConvId,
          cOfferId,
          cOfferName,
          cMerchantId,
          cUserId,
          cStatus,
          cDt,
          cCurr,
          cSale,
          cPayout,
          cCreated,
        ],
      );
    }

    // 6. points (batched by 5,000)
    const hotPointFloor = Math.min(60, Math.floor(preset.points * 0.05));
    for (let offset = 0; offset < preset.points; offset += BATCH) {
      const end = Math.min(offset + BATCH, preset.points);
      const docs = [];
      const pId = [];
      const pUid = [];
      const pKind = [];
      const pVal = [];
      const pType = [];
      const pAction = [];
      const pCreated = [];

      for (let i = offset; i < end; i += 1) {
        const id = hexId("e500", i + 1);
        const uIdx = i < hotPointFloor ? 0 : i % preset.users;
        const ts = new Date(baseTs + i * 2_000);
        docs.push({
          _id: new ObjectId(id),
          user_id: userOids[uIdx],
          point: 10,
          type: "checkin",
          action: "credit",
          createdAt: ts,
        });
        pId.push(id);
        pUid.push(userIds[uIdx]);
        pKind.push("objectid");
        pVal.push(10);
        pType.push("checkin");
        pAction.push("credit");
        pCreated.push(ts.toISOString());
      }

      await mongoDb.collection("points").insertMany(docs, { ordered: false });
      await pgClient.query(
        `INSERT INTO points (id, user_id, user_id_kind, point, type, action, created_at)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::double precision[], $5::text[], $6::text[], $7::timestamptz[])`,
        [pId, pUid, pKind, pVal, pType, pAction, pCreated],
      );
    }

    // 7. withdraws
    const hotWithdrawFloor = Math.min(12, Math.floor(preset.withdraws * 0.25));
    const wDocs = [];
    const wId = [];
    const wUid = [];
    const wTotal = [];
    const wNet = [];
    const wFee = [];
    const wStatus = [];
    const wMethod = [];
    const wCurr = [];
    const wCreated = [];
    for (let i = 0; i < preset.withdraws; i += 1) {
      const id = hexId("f600", i + 1);
      const uIdx = i < hotWithdrawFloor ? 0 : i % preset.users;
      const status = withdrawStatuses[i % withdrawStatuses.length];
      const ts = new Date(baseTs + i * 10_000);
      wDocs.push({
        _id: new ObjectId(id),
        user_id: userOids[uIdx],
        amount_total: Decimal128.fromString("100.00"),
        amount_net: Decimal128.fromString("95.00"),
        percent_fee: Decimal128.fromString("5.00"),
        status,
        method: "bank_transfer",
        conversion_id: [i + 1],
        currency: "THB",
        createdAt: ts,
      });
      wId.push(id);
      wUid.push(userIds[uIdx]);
      wTotal.push("100.00");
      wNet.push("95.00");
      wFee.push("5.00");
      wStatus.push(status);
      wMethod.push("bank_transfer");
      wCurr.push("THB");
      wCreated.push(ts.toISOString());
    }
    await mongoDb.collection("withdraws").insertMany(wDocs, { ordered: false });
    await pgClient.query(
      `INSERT INTO withdraws (id, user_id, amount_total, amount_net, percent_fee, status, method, conversion_id, currency, created_at)
       SELECT id, uid, tot::exact_decimal, net::exact_decimal, fee::exact_decimal, st, meth, ARRAY[1]::bigint[], curr, cat
       FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::timestamptz[])
         AS t(id, uid, tot, net, fee, st, meth, curr, cat)`,
      [wId, wUid, wTotal, wNet, wFee, wStatus, wMethod, wCurr, wCreated],
    );

    // 8. wallet_adjustments
    const waDocs = [];
    const waId = [];
    const waUid = [];
    const waType = [];
    const waAmt = [];
    const waReason = [];
    const waAdminId = [];
    const waAdminName = [];
    const waKey = [];
    const waHash = [];
    const waCreated = [];
    for (let i = 0; i < preset.walletAdjustments; i += 1) {
      const id = hexId("a700", i + 1);
      const uIdx = i < 6 ? 0 : i % preset.users;
      const ts = new Date(baseTs + i * 5_000);
      waDocs.push({
        _id: new ObjectId(id),
        user_id: userOids[uIdx],
        type: "credit",
        amount: Decimal128.fromString("5.00"),
        reason: "benchmark_seed",
        admin_id: "bench_admin",
        admin_name: "Bench Admin",
        idempotency_key: `bench-${i + 1}`,
        idempotency_effect_hash: `hash-${i + 1}`,
        createdAt: ts,
      });
      waId.push(id);
      waUid.push(userIds[uIdx]);
      waType.push("credit");
      waAmt.push("5.00");
      waReason.push("benchmark_seed");
      waAdminId.push("bench_admin");
      waAdminName.push("Bench Admin");
      waKey.push(`bench-${i + 1}`);
      waHash.push(`hash-${i + 1}`);
      waCreated.push(ts.toISOString());
    }
    await mongoDb
      .collection("wallet_adjustments")
      .insertMany(waDocs, { ordered: false });
    await pgClient.query(
      `INSERT INTO wallet_adjustments (id, user_id, type, amount, reason, admin_id, admin_name, idempotency_key, idempotency_effect_hash, created_at)
       SELECT id, uid, tp, amt::exact_decimal, rsn, aid, aname, ikey, ihash, cat
       FROM UNNEST($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::timestamptz[])
         AS t(id, uid, tp, amt, rsn, aid, aname, ikey, ihash, cat)`,
      [
        waId,
        waUid,
        waType,
        waAmt,
        waReason,
        waAdminId,
        waAdminName,
        waKey,
        waHash,
        waCreated,
      ],
    );

    // Ensure MongoDB indexes align with production schemas / PG 0061 indexes
    await Promise.all([
      mongoDb
        .collection("market_app_chrome")
        .createIndex({ market: 1, slot: 1 }),
      mongoDb
        .collection("offers")
        .createIndex({ default_country: 1, disabled: 1, extra_store_sort: -1 }),
      mongoDb.collection("offers").createIndex({ brand_id: 1, disabled: 1 }),
      mongoDb
        .collection("offers")
        .createIndex({ status: 1, datetime_created: -1 }),
      mongoDb
        .collection("conversions")
        .createIndex({ user_id: 1, createdAt: -1 }),
      mongoDb
        .collection("withdraws")
        .createIndex({ user_id: 1, createdAt: -1 }),
      mongoDb
        .collection("wallet_adjustments")
        .createIndex({ user_id: 1, createdAt: -1 }),
      mongoDb.collection("points").createIndex({ user_id: 1, createdAt: -1 }),
    ]);

    await pgClient.query(
      `ANALYZE market_app_chrome, users, brands, offers, conversions, withdraws, wallet_adjustments, points`,
    );

    return {
      userId: userIds[0],
      userOid: userOids[0],
      brandId: brandIds[0],
      brandOid: brandOids[0],
      market: "TH",
      country: "TH",
      convStatus: "approved",
    };
  } finally {
    pgClient.release();
  }
}

async function timeIterations(warmup, measured, fn) {
  for (let i = 0; i < warmup; i += 1) {
    await fn();
  }
  const samples = [];
  for (let i = 0; i < measured; i += 1) {
    const start = process.hrtime.bigint();
    await fn();
    const elapsedNs = Number(process.hrtime.bigint() - start);
    samples.push(elapsedNs / 1_000_000);
  }
  return computePercentiles(samples);
}

function formatMarkdownReport({ scale, preset, iterations, routes, verdict }) {
  const lines = [
    `# Gate B Speed Benchmark (\`--scale=${scale}\`, ${iterations} iterations/route)`,
    "",
    `Dataset: ${preset.users} users, ${preset.brands} brands, ${preset.offers} offers, ${preset.conversions} conversions, ${preset.points} points, ${preset.withdraws} withdraws`,
    "",
    "| Route | Mongo p50 / p95 / p99 (ms) | PG19 p50 / p95 / p99 (ms) | PG19 EXPLAIN Scan Types | Limit (p50/p95/p99) | Status |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const r of routes) {
    const mongoTxt = `${r.mongo.p50Ms} / ${r.mongo.p95Ms} / ${r.mongo.p99Ms}`;
    const pgTxt = `${r.postgres.p50Ms} / ${r.postgres.p95Ms} / ${r.postgres.p99Ms}`;
    const scansTxt = r.pgExplain.scanTypes.join("; ");
    const limTxt = `${r.limit.p50Ms} / ${r.limit.p95Ms} / ${r.limit.p99Ms}`;
    const status = r.withinLimit ? "PASS" : "FAIL";
    lines.push(
      `| \`${r.id}\` | ${mongoTxt} | ${pgTxt} | ${scansTxt} | ${limTxt} | ${status} |`,
    );
  }
  lines.push("");
  lines.push(
    `Verdict: **${verdict.ok ? "PASS" : "FAIL"}** (${verdict.violations.length} limit violation(s))`,
  );
  return lines.join("\n");
}

/**
 * Boots ephemeral MongoDB 8.3.7 and PostgreSQL 19.0, seeds synthetic dataset,
 * benchmarks all 8 API query patterns, collects PG EXPLAIN plans, and checks limits.
 */
export async function runSelfContainedBenchmark({
  scale = "smoke",
  iterations,
  limits,
  limitsPath = DEFAULT_LIMITS_PATH,
  schema = DEFAULT_SCHEMA,
  env = process.env,
} = {}) {
  if (scale !== "smoke" && scale !== "real") {
    throw new Error(`InvalidScale: ${scale}`);
  }
  assertSqlIdentifier(schema);
  const preset = SCALE_PRESETS[scale];
  const measuredIterations = iterations ?? preset.defaultIterations;
  const loadedLimits = limits ?? loadLimits(limitsPath);
  const drivers = loadDrivers();

  const cacheRoot =
    env.MONGO_TEST_CACHE_DIR || path.join(REPO_ROOT, ".cache", "mongodb");
  const osRelease = existsSync("/etc/os-release")
    ? readFileSync("/etc/os-release", "utf8")
    : "";
  const buildPath = buildPathFor({
    platform: process.platform,
    arch: process.arch,
    osRelease,
  });
  if (!buildPath) {
    throw new Error("MongoBuildUnsupported: no pinned mongod build for host");
  }
  const mongodPath = await ensureMongod(buildPath, {
    cacheRoot,
    report: () => undefined,
  });

  const mongoTmpDir = mkdtempSync(
    path.join(os.tmpdir(), "gogocash-bench-mongo-"),
  );
  let mongoServer;
  let mongoClient;
  let pgServer;

  try {
    mongoServer = await startReplicaSet(mongodPath, mongoTmpDir, {
      mongodPin: PINNED_MONGOD_SHA256[buildPath],
    });
    const mongoUri = `mongodb://127.0.0.1:${mongoServer.port}/bench_${scale}?replicaSet=rs0`;
    mongoClient = new drivers.mongodb.MongoClient(mongoUri, {
      serverSelectionTimeoutMS: 10_000,
    });
    await mongoClient.connect();
    const mongoDb = mongoClient.db(`bench_${scale}`);

    pgServer = await startThrowawayPg19({
      schema,
      maxMigration: MAX_BENCH_MIGRATION,
      env,
    });

    const target = await seedDatasets(
      mongoDb,
      pgServer.pool,
      schema,
      preset,
      drivers,
    );
    const routeSpecs = buildRouteSpecs(target);

    const pgBenchClient = await pgServer.pool.connect();
    const routeResults = [];
    try {
      await pgBenchClient.query(`SET search_path TO "${schema}"`);

      for (const spec of routeSpecs) {
        const mongoStats = await timeIterations(
          preset.warmupIterations,
          measuredIterations,
          () => spec.mongoRun(mongoDb),
        );

        const pgStats = await timeIterations(
          preset.warmupIterations,
          measuredIterations,
          () => pgBenchClient.query(spec.pgSql, spec.pgParams),
        );

        const explainRes = await pgBenchClient.query(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${spec.pgSql}`,
          spec.pgParams,
        );
        const rawPlan = explainRes.rows?.[0]?.["QUERY PLAN"]?.[0] ?? {};
        const scanTypes = extractPlanScanTypes(rawPlan);
        const explainTimeMs = roundMs(Number(rawPlan["Execution Time"] ?? 0));

        const limit = loadedLimits.routes?.[spec.id] ?? {
          p50Ms: 0,
          p95Ms: 0,
          p99Ms: 0,
        };
        const routeCheck = evaluateSpeedLimits(
          [{ id: spec.id, mongo: mongoStats, postgres: pgStats }],
          { routes: { [spec.id]: limit } },
        );

        routeResults.push({
          id: spec.id,
          label: spec.label,
          mongo: mongoStats,
          postgres: pgStats,
          pgExplain: {
            scanTypes,
            executionTimeMs: explainTimeMs,
          },
          limit,
          withinLimit: routeCheck.ok,
        });
      }
    } finally {
      pgBenchClient.release();
    }

    const verdict = evaluateSpeedLimits(routeResults, loadedLimits);
    const markdown = formatMarkdownReport({
      scale,
      preset,
      iterations: measuredIterations,
      routes: routeResults,
      verdict,
    });

    return {
      ok: verdict.ok,
      scale,
      iterations: measuredIterations,
      counts: {
        users: preset.users,
        brands: preset.brands,
        offers: preset.offers,
        conversions: preset.conversions,
        points: preset.points,
        withdraws: preset.withdraws,
        walletAdjustments: preset.walletAdjustments,
      },
      routes: routeResults,
      violations: verdict.violations,
      markdown,
    };
  } finally {
    await mongoClient?.close().catch(() => undefined);
    if (mongoServer) {
      await stopReplicaSet(mongoServer, { report: () => undefined }).catch(
        () => undefined,
      );
    }
    rmSync(mongoTmpDir, { recursive: true, force: true });
    await pgServer?.close().catch(() => undefined);
  }
}

async function runBenchmarkCli(
  argv = process.argv.slice(2),
  env = process.env,
  io = { log: (line) => console.log(line) },
) {
  const opts = parseBenchmarkArgs(argv);
  const limits = loadLimits(opts.limitsPath);

  if (opts.dryRun) {
    const preset = SCALE_PRESETS[opts.scale];
    const routeIds = Object.keys(limits.routes ?? {});
    const summary = {
      mode: "dry-run",
      scale: opts.scale,
      iterations: opts.iterations ?? preset.defaultIterations,
      routeCount: routeIds.length,
      routes: routeIds,
    };
    io.log(
      opts.json
        ? JSON.stringify(summary, null, 2)
        : `[speed-benchmark] dry-run (${opts.scale}): ${routeIds.join(", ")}`,
    );
    return { ok: true, dryRun: true, ...summary };
  }

  if (!opts.selfContained) {
    throw new Error("MissingMode: pass --self-contained or --dry-run");
  }

  const report = await runSelfContainedBenchmark({
    scale: opts.scale,
    iterations: opts.iterations,
    limits,
    env,
  });
  io.log(opts.json ? JSON.stringify(report, null, 2) : report.markdown);
  return report;
}

const isEntrypoint =
  process.argv[1] &&
  realpathSync(process.argv[1]) ===
    realpathSync(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  runBenchmarkCli(process.argv.slice(2), process.env)
    .then((result) => {
      if (!result.ok) {
        process.exitCode = 1;
      }
    })
    .catch((error) => {
      const msg = error instanceof Error ? error.message : String(error);
      console.error("[speed-benchmark]", redactSensitiveText(msg));
      process.exitCode = 1;
    });
}
