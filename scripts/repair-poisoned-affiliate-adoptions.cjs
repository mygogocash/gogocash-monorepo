#!/usr/bin/env node
"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { isIP } = require("node:net");
const { MongoClient } = require("mongodb");
const { getDomain } = require("tldts");
const reconciliation = require("./reconcile-affiliate-mint-reservations.cjs");

const REPORT_SCHEMA = "gogocash.affiliate-poisoned-adoption-repair.v1";
const RESERVATION_COLLECTION = "affiliate_mint_reservations";
const DEEPLINK_COLLECTION = "deeplinks";
const ACTIVITY_COLLECTION = "admin_activity_events";
const SENTINEL_COLLECTION = "environment_sentinels";
const SENTINEL_ID = "gogocash-affiliate-poisoned-adoption-repair-v1";
const SENTINEL_PURPOSE = "affiliate-poisoned-adoption-repair";
const AUTO_ADOPT_ACTION = "affiliate.stuck_reservation.auto_adopted";
const REPAIR_ACTION = "affiliate.stuck_reservation.poison_repaired";
const REPAIR_AUTHORIZATION = "issue-1559-approved-poison-repair";
const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 500;
const ALLOWED_ENVIRONMENTS = new Set(["dev", "staging", "production"]);

class PoisonRepairError extends Error {
  constructor(code, message, report) {
    super(message);
    this.name = "PoisonRepairError";
    this.code = code;
    this.report = report;
  }
}

function requireEnvironment(value) {
  const environment = typeof value === "string" ? value.trim() : "";
  if (!ALLOWED_ENVIRONMENTS.has(environment)) {
    throw new PoisonRepairError(
      "ENVIRONMENT_REQUIRED",
      "Environment must be dev, staging, or production.",
    );
  }
  return environment;
}

function normalizeMode(value) {
  const mode =
    typeof value === "string" && value.trim() ? value.trim() : "audit";
  if (mode !== "audit" && mode !== "repair") {
    throw new PoisonRepairError(
      "INVALID_MODE",
      "Poisoned-adoption mode must be audit or repair.",
    );
  }
  return mode;
}

function normalizeBatchSize(value) {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_BATCH_SIZE;
  }
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH_SIZE) {
    throw new PoisonRepairError(
      "INVALID_BATCH_SIZE",
      `Batch size must be an integer from 1 to ${MAX_BATCH_SIZE}.`,
    );
  }
  return size;
}

function expectedConfirmation(environment) {
  return `repair-poisoned-affiliate-adoptions-${environment}`;
}

function canonicalHttpUrl(value, allowEmpty = false) {
  if (allowEmpty && value === "") return "";
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password ||
      url.toString() !== trimmed
    ) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

function trustedInvolveLink(
  value,
  configuredHosts = process.env.INVOLVE_TRACKING_HOSTS,
) {
  const canonical = canonicalHttpUrl(value);
  if (!canonical) return null;
  const host = new URL(canonical).hostname.toLowerCase().replace(/^www\./, "");
  const authorityHost = (value) => {
    if (typeof value !== "string" || !value.trim()) return null;
    const candidate = value.includes("://")
      ? canonicalHttpUrl(value.trim())
      : canonicalHttpUrl(`https://${value.trim()}`);
    if (!candidate) return null;
    const authority = new URL(candidate).hostname
      .toLowerCase()
      .replace(/^www\./, "");
    return isIP(authority) === 0 &&
      getDomain(authority, { allowPrivateDomains: true })
      ? authority
      : null;
  };
  const authorities = ["invol.co", "invl.me"];
  if (typeof configuredHosts === "string") {
    authorities.push(
      ...configuredHosts
        .split(",")
        .map(authorityHost)
        .filter((entry) => entry !== null),
    );
  }
  return authorities.some(
    (authority) => host === authority || host.endsWith(`.${authority}`),
  )
    ? canonical
    : null;
}

function cacheIdentityFilter(row) {
  return {
    source: row.source,
    user_id: row.user_id,
    offer_id: row.offer_id,
    merchant_id: row.merchant_id,
    destination_hash: row.destination_hash,
  };
}

function classifyPoisonedReservation(row, caches, configuredHosts) {
  const destination = canonicalHttpUrl(row?.destination_url, true);
  const structurallySafe =
    row?.status === "provider_succeeded" &&
    !canonicalHttpUrl(row?.tracked_deeplink) &&
    row?.source === "involve" &&
    row?.user_id &&
    Number.isFinite(row?.offer_id) &&
    Number.isFinite(row?.merchant_id) &&
    typeof row?.destination_hash === "string" &&
    destination !== null &&
    row.destination_hash ===
      reconciliation.destinationIdentityHash(destination) &&
    String(row._id) === reconciliation.reservationIdentityId(row);
  if (!structurallySafe || caches.length !== 1) return null;

  const [cache] = caches;
  const trackedDeeplink = trustedInvolveLink(cache.deeplink, configuredHosts);
  const exact =
    cache.source === row.source &&
    String(cache.user_id) === String(row.user_id) &&
    cache.offer_id === row.offer_id &&
    cache.merchant_id === row.merchant_id &&
    cache.destination_hash === row.destination_hash &&
    cache.destination_url === destination;
  return exact && trackedDeeplink ? trackedDeeplink : null;
}

function buildEvidencePlanHash({
  environment,
  destinationIdentityIndexReady,
  candidates,
  unrepairable,
  notAutoAdopted,
}) {
  const identity = (row) => [
    String(row._id),
    row.source,
    String(row.user_id),
    row.offer_id,
    row.merchant_id,
    row.destination_hash,
    row.destination_url,
  ];
  const plan = {
    schema: REPORT_SCHEMA,
    target: "auto_adopted_provider_succeeded_missing_tracked_deeplink",
    environment,
    destinationIdentityIndexReady,
    candidates: candidates
      .map(({ row, trackedDeeplink }) => [
        ...identity(row),
        createHash("sha256").update(trackedDeeplink, "utf8").digest("hex"),
      ])
      .sort(),
    unrepairable: unrepairable.map(identity).sort(),
    notAutoAdopted: notAutoAdopted.map(identity).sort(),
  };
  return createHash("sha256")
    .update(JSON.stringify(plan), "utf8")
    .digest("hex");
}

async function assertRepairAuthorization(db, options) {
  if (options.authorization !== REPAIR_AUTHORIZATION) {
    throw new PoisonRepairError(
      "AUTHORIZATION_REQUIRED",
      `Repair requires REPAIR_AUTHORIZATION=${REPAIR_AUTHORIZATION}.`,
    );
  }
  if (options.confirmation !== expectedConfirmation(options.environment)) {
    throw new PoisonRepairError(
      "CONFIRMATION_REQUIRED",
      `Repair requires CONFIRM_REPAIR_WRITE=${expectedConfirmation(options.environment)}.`,
    );
  }
  if (!options.auditRunId) {
    throw new PoisonRepairError(
      "APPROVED_AUDIT_REQUIRED",
      "Repair requires the reviewed dry-run id for the repair audit trail.",
    );
  }
  if (
    !options.evidencePlanHash ||
    options.evidencePlanHash !== options.approvedEvidencePlanHash
  ) {
    throw new PoisonRepairError(
      "APPROVED_EVIDENCE_PLAN_REQUIRED",
      "Repair requires the reviewed deterministic evidence-plan hash.",
    );
  }
  const sentinel = await db.collection(SENTINEL_COLLECTION).findOne({
    _id: SENTINEL_ID,
  });
  if (
    !sentinel ||
    sentinel.environment !== options.environment ||
    sentinel.purpose !== SENTINEL_PURPOSE ||
    sentinel.write_enabled !== true ||
    sentinel.approved_audit_run_id !== options.auditRunId ||
    sentinel.approved_evidence_plan_hash !== options.evidencePlanHash
  ) {
    throw new PoisonRepairError(
      "SENTINEL_REQUIRED",
      "The exact poisoned-adoption repair sentinel, audit id, and evidence-plan hash are required.",
    );
  }
}

async function auditPoisonedAffiliateAdoptions({
  db,
  environment: requestedEnvironment,
  mode: requestedMode,
  batchSize: requestedBatchSize,
  authorization,
  confirmation,
  auditRunId,
  approvedEvidencePlanHash,
  runInTransaction,
  configuredHosts,
  now = new Date(),
}) {
  const environment = requireEnvironment(requestedEnvironment);
  const mode = normalizeMode(requestedMode);
  const batchSize = normalizeBatchSize(requestedBatchSize);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new PoisonRepairError("INVALID_TIME", "Repair time is invalid.");
  }

  const reservations = db.collection(RESERVATION_COLLECTION);
  const deeplinks = db.collection(DEEPLINK_COLLECTION);
  const activities = db.collection(ACTIVITY_COLLECTION);
  const destinationIdentityIndexReady = (await deeplinks.indexes()).some(
    reconciliation.isExactDestinationIdentityIndex,
  );
  const poisonRows = await reservations
    .find({
      status: "provider_succeeded",
      tracked_deeplink: { $exists: false },
    })
    .sort({ _id: 1 })
    .limit(batchSize + 1)
    .toArray();
  const truncated = poisonRows.length > batchSize;
  const batch = poisonRows.slice(0, batchSize);
  const batchEntityIds = batch.map((row) => String(row._id));
  const autoAdoptions = await activities
    .find({
      action: AUTO_ADOPT_ACTION,
      entity_type: "affiliate_mint_reservation",
      entity_id: { $in: batchEntityIds },
    })
    .sort({ _id: 1 })
    .toArray();
  const autoAdoptedIds = new Set(
    autoAdoptions.map((activity) => String(activity.entity_id)),
  );
  const candidates = [];
  const unrepairable = [];
  const notAutoAdopted = [];

  for (const row of batch) {
    if (!autoAdoptedIds.has(String(row._id))) {
      notAutoAdopted.push(row);
      continue;
    }
    const caches = await deeplinks
      .find(cacheIdentityFilter(row))
      .sort({ _id: 1 })
      .limit(2)
      .toArray();
    const trackedDeeplink = classifyPoisonedReservation(
      row,
      caches,
      configuredHosts,
    );
    if (trackedDeeplink) candidates.push({ row, trackedDeeplink });
    else unrepairable.push(row);
  }

  const evidencePlanHash = buildEvidencePlanHash({
    environment,
    destinationIdentityIndexReady,
    candidates,
    unrepairable,
    notAutoAdopted,
  });
  const runId = mode === "repair" ? auditRunId : randomUUID();
  const report = {
    schema: REPORT_SCHEMA,
    runId,
    completedAt: now.toISOString(),
    environment,
    mode,
    batchSize,
    truncated,
    activityTruncated: false,
    evidencePlanHash,
    safety: { destinationIdentityIndexReady },
    counts: {
      providerSucceededMissingTrackedDeeplink: batch.length,
      autoAdoptedAuditRowsScanned: autoAdoptions.length,
      autoAdoptedMissingTrackedDeeplink:
        candidates.length + unrepairable.length,
      repairCandidates: candidates.length,
      unrepairable: unrepairable.length,
      notAutoAdopted: notAutoAdopted.length,
      changed: 0,
      racedOrAlreadyRepaired: 0,
    },
    opaqueIds: {
      repairCandidates: candidates.map(({ row }) =>
        reconciliation.opaqueId(row._id),
      ),
      unrepairable: unrepairable.map((row) => reconciliation.opaqueId(row._id)),
      notAutoAdopted: notAutoAdopted.map((row) =>
        reconciliation.opaqueId(row._id),
      ),
    },
  };
  if (mode === "audit") return report;

  await assertRepairAuthorization(db, {
    environment,
    authorization,
    confirmation,
    auditRunId,
    evidencePlanHash,
    approvedEvidencePlanHash,
  });
  if (!destinationIdentityIndexReady) {
    throw new PoisonRepairError(
      "DESTINATION_INDEX_REQUIRED",
      "Repair requires the exact unique destination identity index.",
      report,
    );
  }
  if (unrepairable.length > 0 || notAutoAdopted.length > 0) {
    throw new PoisonRepairError(
      "UNREPAIRABLE_ROWS_PRESENT",
      "Repair refused because the audited batch contains unproven rows.",
      report,
    );
  }
  if (typeof runInTransaction !== "function") {
    throw new PoisonRepairError(
      "TRANSACTION_REQUIRED",
      "Repair requires a MongoDB transaction runner.",
      report,
    );
  }

  for (const candidate of candidates) {
    await runInTransaction(async (session) => {
      const { row } = candidate;
      const fresh = await reservations.findOne(
        {
          _id: row._id,
          status: "provider_succeeded",
          source: row.source,
          user_id: row.user_id,
          offer_id: row.offer_id,
          merchant_id: row.merchant_id,
          destination_hash: row.destination_hash,
          destination_url: row.destination_url,
          tracked_deeplink: { $exists: false },
        },
        { session },
      );
      if (!fresh) {
        report.counts.racedOrAlreadyRepaired += 1;
        return;
      }
      const caches = await deeplinks
        .find(cacheIdentityFilter(fresh), { session })
        .sort({ _id: 1 })
        .limit(2)
        .toArray();
      const trackedDeeplink = classifyPoisonedReservation(
        fresh,
        caches,
        configuredHosts,
      );
      if (!trackedDeeplink) {
        throw new PoisonRepairError(
          "REPAIR_EVIDENCE_CHANGED",
          "Exact repair evidence changed after the dry run.",
          report,
        );
      }
      const result = await reservations.updateOne(
        {
          _id: fresh._id,
          status: "provider_succeeded",
          source: fresh.source,
          user_id: fresh.user_id,
          offer_id: fresh.offer_id,
          merchant_id: fresh.merchant_id,
          destination_hash: fresh.destination_hash,
          destination_url: fresh.destination_url,
          tracked_deeplink: { $exists: false },
        },
        {
          $set: {
            tracked_deeplink: trackedDeeplink,
            provider_succeeded_at: fresh.provider_succeeded_at ?? now,
            updated_at: now,
          },
        },
        { session },
      );
      if (result.matchedCount !== 1 || result.modifiedCount !== 1) {
        throw new PoisonRepairError(
          "REPAIR_RACE",
          "Poisoned reservation lost its repair fence.",
          report,
        );
      }
      await activities.insertOne(
        {
          occurred_at: now,
          actor_type: "system",
          actor_id: "system:affiliate-poison-repair",
          action: REPAIR_ACTION,
          entity_type: "affiliate_mint_reservation",
          entity_id: String(fresh._id),
          summary: "Repaired poisoned auto-adopted affiliate reservation",
          metadata: {
            audit_run_id: auditRunId,
            evidence_plan_hash: evidencePlanHash,
          },
        },
        { session },
      );
      report.counts.changed += 1;
    });
  }
  return report;
}

function requiredEnvironmentVariable(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new PoisonRepairError("CONFIG_REQUIRED", `${name} is required.`);
  }
  return value;
}

function sanitizedErrorContext(error) {
  const candidate =
    error && typeof error === "object" ? error : Object.create(null);
  const name =
    typeof candidate.name === "string" && candidate.name.trim()
      ? candidate.name.trim()
      : "unknown";
  const code =
    typeof candidate.code === "number" || typeof candidate.code === "string"
      ? String(candidate.code)
      : "unknown";
  return { name, code };
}

async function cli() {
  const client = new MongoClient(requiredEnvironmentVariable("MONGO_URI"));
  try {
    await client.connect();
    const db = client.db();
    const runInTransaction = async (work) => {
      const session = client.startSession();
      try {
        await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };
    const report = await auditPoisonedAffiliateAdoptions({
      db,
      environment: requiredEnvironmentVariable("QA_ENV"),
      mode: process.env.POISON_REPAIR_MODE,
      batchSize: process.env.POISON_REPAIR_BATCH_SIZE,
      authorization: process.env.REPAIR_AUTHORIZATION,
      confirmation: process.env.CONFIRM_REPAIR_WRITE,
      auditRunId: process.env.AUDIT_RUN_ID,
      approvedEvidencePlanHash: process.env.APPROVED_EVIDENCE_PLAN_HASH,
      runInTransaction,
    });
    process.stdout.write(`${JSON.stringify(report)}\n`);
  } finally {
    await client.close();
  }
}

module.exports = {
  AUTO_ADOPT_ACTION,
  DEFAULT_BATCH_SIZE,
  REPAIR_ACTION,
  REPAIR_AUTHORIZATION,
  REPORT_SCHEMA,
  SENTINEL_ID,
  SENTINEL_PURPOSE,
  PoisonRepairError,
  auditPoisonedAffiliateAdoptions,
  buildEvidencePlanHash,
  canonicalHttpUrl,
  classifyPoisonedReservation,
  expectedConfirmation,
  sanitizedErrorContext,
  trustedInvolveLink,
};

if (require.main === module) {
  cli().catch((error) => {
    const errorContext = sanitizedErrorContext(error);
    const safe = {
      schema: REPORT_SCHEMA,
      ok: false,
      code:
        error instanceof PoisonRepairError
          ? error.code
          : "POISON_REPAIR_FAILED",
      message:
        error instanceof PoisonRepairError
          ? error.message
          : "Poisoned affiliate adoption audit failed.",
      ...(error instanceof PoisonRepairError && error.report
        ? { report: error.report }
        : {}),
      errorContext,
    };
    process.stderr.write(`${JSON.stringify(safe)}\n`);
    process.exitCode = 1;
  });
}
