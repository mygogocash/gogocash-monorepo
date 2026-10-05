#!/usr/bin/env node
'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const { MongoClient } = require('mongodb');
const { getDomain } = require('tldts');
const reconciliation = require('../../../scripts/reconcile-affiliate-mint-reservations.cjs');

const REPORT_SCHEMA = 'gogocash.affiliate-poisoned-adoption-repair.v1';
const RESERVATION_COLLECTION = 'affiliate_mint_reservations';
const DEEPLINK_COLLECTION = 'deeplinks';
const ACTIVITY_COLLECTION = 'admin_activity_events';
const SENTINEL_COLLECTION = 'environment_sentinels';
const SENTINEL_ID = 'gogocash-affiliate-poisoned-adoption-repair-v1';
const SENTINEL_PURPOSE = 'affiliate-poisoned-adoption-repair';
const AUTO_ADOPT_ACTION = 'affiliate.stuck_reservation.auto_adopted';
const REPAIR_ACTION = 'affiliate.stuck_reservation.poison_repaired';
const REPAIR_AUTHORIZATION = 'issue-1559-approved-poison-repair';
const DEFAULT_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 500;
const ALLOWED_ENVIRONMENTS = new Set(['dev', 'staging', 'production']);
const TARGET_FINGERPRINT_PREFIX = 'gogocash-mongo-target/v1:sha256:';
const TARGET_FINGERPRINT_PATTERN =
  /^gogocash-mongo-target\/v1:sha256:[a-f0-9]{64}$/;

class PoisonRepairError extends Error {
  constructor(code, message, report) {
    super(message);
    this.name = 'PoisonRepairError';
    this.code = code;
    this.report = report;
  }
}

function requireEnvironment(value) {
  const environment = typeof value === 'string' ? value.trim() : '';
  if (!ALLOWED_ENVIRONMENTS.has(environment)) {
    throw new PoisonRepairError(
      'ENVIRONMENT_REQUIRED',
      'Environment must be dev, staging, or production.',
    );
  }
  return environment;
}

function normalizeMode(value) {
  const mode =
    typeof value === 'string' && value.trim() ? value.trim() : 'audit';
  if (mode !== 'audit' && mode !== 'repair') {
    throw new PoisonRepairError(
      'INVALID_MODE',
      'Poisoned-adoption mode must be audit or repair.',
    );
  }
  return mode;
}

function normalizeBatchSize(value) {
  if (value === undefined || value === null || value === '') {
    return DEFAULT_BATCH_SIZE;
  }
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH_SIZE) {
    throw new PoisonRepairError(
      'INVALID_BATCH_SIZE',
      `Batch size must be an integer from 1 to ${MAX_BATCH_SIZE}.`,
    );
  }
  return size;
}

async function mongoTargetFingerprint(db) {
  const databaseName =
    typeof db?.databaseName === 'string' ? db.databaseName.trim() : '';
  let hello;
  try {
    hello = await db?.admin?.().command({ hello: 1 });
  } catch {
    throw new PoisonRepairError(
      'TARGET_REQUIRED',
      'Mongo target topology could not be verified.',
    );
  }
  const setName =
    typeof hello?.setName === 'string' ? hello.setName.trim() : '';
  const hosts = [
    ...(Array.isArray(hello?.hosts) ? hello.hosts : []),
    ...(Array.isArray(hello?.passives) ? hello.passives : []),
    ...(Array.isArray(hello?.arbiters) ? hello.arbiters : []),
  ]
    .filter((host) => typeof host === 'string' && host.trim())
    .map((host) => host.trim().toLowerCase())
    .sort();
  const uniqueHosts = [...new Set(hosts)];
  if (!databaseName || !setName || uniqueHosts.length === 0) {
    throw new PoisonRepairError(
      'TARGET_REQUIRED',
      'Mongo target topology and explicit database are required.',
    );
  }
  const digest = createHash('sha256')
    .update(
      JSON.stringify({ databaseName, setName, hosts: uniqueHosts }),
      'utf8',
    )
    .digest('hex');
  return `${TARGET_FINGERPRINT_PREFIX}${digest}`;
}

function requireTargetFingerprint(value) {
  const fingerprint = typeof value === 'string' ? value.trim() : '';
  if (!TARGET_FINGERPRINT_PATTERN.test(fingerprint)) {
    throw new PoisonRepairError(
      'TARGET_REQUIRED',
      'The opaque Mongo target fingerprint is required.',
    );
  }
  return fingerprint;
}

function expectedConfirmation(environment, targetFingerprint) {
  const fingerprint = requireTargetFingerprint(targetFingerprint);
  const shortFingerprint = fingerprint.slice(
    TARGET_FINGERPRINT_PREFIX.length,
    TARGET_FINGERPRINT_PREFIX.length + 12,
  );
  return `repair-poisoned-affiliate-adoptions-${environment}-${shortFingerprint}`;
}

function canonicalHttpUrl(value, allowEmpty = false) {
  if (allowEmpty && value === '') return '';
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    if (
      (url.protocol !== 'https:' && url.protocol !== 'http:') ||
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
  const host = new URL(canonical).hostname.toLowerCase().replace(/^www\./, '');
  const authorityHost = (value) => {
    if (typeof value !== 'string' || !value.trim()) return null;
    const candidate = value.includes('://')
      ? canonicalHttpUrl(value.trim())
      : canonicalHttpUrl(`https://${value.trim()}`);
    if (!candidate) return null;
    const authority = new URL(candidate).hostname
      .toLowerCase()
      .replace(/^www\./, '');
    return isIP(authority) === 0 &&
      getDomain(authority, { allowPrivateDomains: true })
      ? authority
      : null;
  };
  const authorities = ['invol.co', 'invl.me'];
  if (typeof configuredHosts === 'string') {
    authorities.push(
      ...configuredHosts
        .split(',')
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
    row?.status === 'provider_succeeded' &&
    !canonicalHttpUrl(row?.tracked_deeplink) &&
    row?.source === 'involve' &&
    row?.user_id &&
    Number.isFinite(row?.offer_id) &&
    Number.isFinite(row?.merchant_id) &&
    typeof row?.destination_hash === 'string' &&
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
  targetFingerprint,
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
    target: 'auto_adopted_provider_succeeded_missing_tracked_deeplink',
    environment,
    targetFingerprint,
    destinationIdentityIndexReady,
    candidates: candidates
      .map(({ row, trackedDeeplink, autoAdoption }) => [
        ...identity(row),
        createHash('sha256').update(trackedDeeplink, 'utf8').digest('hex'),
        createHash('sha256')
          .update(String(autoAdoption._id), 'utf8')
          .digest('hex'),
      ])
      .sort(),
    unrepairable: unrepairable.map(identity).sort(),
    notAutoAdopted: notAutoAdopted.map(identity).sort(),
  };
  return createHash('sha256')
    .update(JSON.stringify(plan), 'utf8')
    .digest('hex');
}

async function assertRepairSentinel(db, options, session) {
  const sentinel = await db
    .collection(SENTINEL_COLLECTION)
    .findOne({ _id: SENTINEL_ID }, session ? { session } : undefined);
  if (
    !sentinel ||
    sentinel.environment !== options.environment ||
    sentinel.purpose !== SENTINEL_PURPOSE ||
    sentinel.write_enabled !== true ||
    sentinel.approved_audit_run_id !== options.auditRunId ||
    sentinel.approved_evidence_plan_hash !== options.evidencePlanHash ||
    sentinel.target_fingerprint !== options.targetFingerprint
  ) {
    throw new PoisonRepairError(
      'SENTINEL_REQUIRED',
      'The exact poisoned-adoption repair sentinel, target, audit id, and evidence-plan hash are required.',
    );
  }
}

async function assertRepairAuthorization(db, options) {
  if (options.authorization !== REPAIR_AUTHORIZATION) {
    throw new PoisonRepairError(
      'AUTHORIZATION_REQUIRED',
      `Repair requires REPAIR_AUTHORIZATION=${REPAIR_AUTHORIZATION}.`,
    );
  }
  if (
    options.confirmation !==
    expectedConfirmation(options.environment, options.targetFingerprint)
  ) {
    throw new PoisonRepairError(
      'CONFIRMATION_REQUIRED',
      'Repair confirmation must bind the environment and opaque Mongo target.',
    );
  }
  if (!options.auditRunId) {
    throw new PoisonRepairError(
      'APPROVED_AUDIT_REQUIRED',
      'Repair requires the reviewed dry-run id for the repair audit trail.',
    );
  }
  if (
    !options.evidencePlanHash ||
    options.evidencePlanHash !== options.approvedEvidencePlanHash
  ) {
    throw new PoisonRepairError(
      'APPROVED_EVIDENCE_PLAN_REQUIRED',
      'Repair requires the reviewed deterministic evidence-plan hash.',
    );
  }
  if (options.approvedTargetFingerprint !== options.targetFingerprint) {
    throw new PoisonRepairError(
      'APPROVED_TARGET_REQUIRED',
      'Repair requires the reviewed opaque Mongo target fingerprint.',
    );
  }
  await assertRepairSentinel(db, options);
}

function continuationReceipt(report, candidates, nextIndex) {
  return {
    schema: `${REPORT_SCHEMA}.continuation.v1`,
    status: 'partial',
    auditRunId: report.runId,
    targetFingerprint: report.targetFingerprint,
    evidencePlanHash: report.evidencePlanHash,
    committed: report.counts.changed,
    racedOrAlreadyRepaired: report.counts.racedOrAlreadyRepaired,
    remainingOpaqueIds: candidates
      .slice(nextIndex)
      .map(({ row }) => reconciliation.opaqueId(row._id)),
    instruction: 'run_fresh_audit_before_continuing',
  };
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
  approvedTargetFingerprint,
  runInTransaction,
  configuredHosts,
  now = new Date(),
}) {
  const environment = requireEnvironment(requestedEnvironment);
  const targetFingerprint = await mongoTargetFingerprint(db);
  const mode = normalizeMode(requestedMode);
  const batchSize = normalizeBatchSize(requestedBatchSize);
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new PoisonRepairError('INVALID_TIME', 'Repair time is invalid.');
  }

  const reservations = db.collection(RESERVATION_COLLECTION);
  const deeplinks = db.collection(DEEPLINK_COLLECTION);
  const activities = db.collection(ACTIVITY_COLLECTION);
  const destinationIdentityIndexReady = (await deeplinks.indexes()).some(
    reconciliation.isExactDestinationIdentityIndex,
  );
  const poisonRows = await reservations
    .find({
      status: 'provider_succeeded',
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
      entity_type: 'affiliate_mint_reservation',
      entity_id: { $in: batchEntityIds },
    })
    .sort({ _id: 1 })
    .toArray();
  const autoAdoptionsByEntityId = new Map();
  for (const activity of autoAdoptions) {
    const entityId = String(activity.entity_id);
    const existing = autoAdoptionsByEntityId.get(entityId) ?? [];
    existing.push(activity);
    autoAdoptionsByEntityId.set(entityId, existing);
  }
  const candidates = [];
  const unrepairable = [];
  const notAutoAdopted = [];

  for (const row of batch) {
    const matchingAutoAdoptions =
      autoAdoptionsByEntityId.get(String(row._id)) ?? [];
    if (matchingAutoAdoptions.length === 0) {
      notAutoAdopted.push(row);
      continue;
    }
    if (matchingAutoAdoptions.length !== 1) {
      unrepairable.push(row);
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
    if (trackedDeeplink) {
      candidates.push({
        row,
        trackedDeeplink,
        autoAdoption: matchingAutoAdoptions[0],
      });
    } else unrepairable.push(row);
  }

  const evidencePlanHash = buildEvidencePlanHash({
    environment,
    targetFingerprint,
    destinationIdentityIndexReady,
    candidates,
    unrepairable,
    notAutoAdopted,
  });
  const runId = mode === 'repair' ? auditRunId : randomUUID();
  const report = {
    schema: REPORT_SCHEMA,
    runId,
    completedAt: now.toISOString(),
    environment,
    targetFingerprint,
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
    postCommitReceipts: [],
  };
  if (mode === 'audit') return report;

  await assertRepairAuthorization(db, {
    environment,
    authorization,
    confirmation,
    auditRunId,
    evidencePlanHash,
    approvedEvidencePlanHash,
    approvedTargetFingerprint,
    targetFingerprint,
  });
  if (!destinationIdentityIndexReady) {
    throw new PoisonRepairError(
      'DESTINATION_INDEX_REQUIRED',
      'Repair requires the exact unique destination identity index.',
      report,
    );
  }
  if (unrepairable.length > 0 || notAutoAdopted.length > 0) {
    throw new PoisonRepairError(
      'UNREPAIRABLE_ROWS_PRESENT',
      'Repair refused because the audited batch contains unproven rows.',
      report,
    );
  }
  if (typeof runInTransaction !== 'function') {
    throw new PoisonRepairError(
      'TRANSACTION_REQUIRED',
      'Repair requires a MongoDB transaction runner.',
      report,
    );
  }

  for (
    let candidateIndex = 0;
    candidateIndex < candidates.length;
    candidateIndex += 1
  ) {
    const candidate = candidates[candidateIndex];
    try {
      const currentIndexes = await deeplinks.indexes();
      if (
        !currentIndexes.some(reconciliation.isExactDestinationIdentityIndex)
      ) {
        throw new PoisonRepairError(
          'DESTINATION_INDEX_REQUIRED',
          'Repair requires the exact unique destination identity index before every transaction.',
          report,
        );
      }
      const outcome = await runInTransaction(async (session) => {
        await assertRepairSentinel(
          db,
          {
            environment,
            auditRunId,
            evidencePlanHash,
            targetFingerprint,
          },
          session,
        );
        const { row } = candidate;
        const currentAutoAdoptions = await activities
          .find(
            {
              action: AUTO_ADOPT_ACTION,
              entity_type: 'affiliate_mint_reservation',
              entity_id: String(row._id),
            },
            { session },
          )
          .sort({ _id: 1 })
          .limit(2)
          .toArray();
        if (
          currentAutoAdoptions.length !== 1 ||
          String(currentAutoAdoptions[0]._id) !==
            String(candidate.autoAdoption._id)
        ) {
          throw new PoisonRepairError(
            'REPAIR_EVIDENCE_CHANGED',
            'Exact auto-adoption evidence changed after approval.',
            report,
          );
        }
        const fresh = await reservations.findOne(
          {
            _id: row._id,
            status: 'provider_succeeded',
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
          return 'raced';
        }
        const caches = await deeplinks
          .find(cacheIdentityFilter(fresh), { session })
          .sort({ _id: 1 })
          .hint(reconciliation.DESTINATION_IDENTITY_INDEX)
          .limit(2)
          .toArray();
        const trackedDeeplink = classifyPoisonedReservation(
          fresh,
          caches,
          configuredHosts,
        );
        if (!trackedDeeplink || trackedDeeplink !== candidate.trackedDeeplink) {
          throw new PoisonRepairError(
            'REPAIR_EVIDENCE_CHANGED',
            'Exact repair evidence changed after the dry run.',
            report,
          );
        }
        const result = await reservations.updateOne(
          {
            _id: fresh._id,
            status: 'provider_succeeded',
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
            'REPAIR_RACE',
            'Poisoned reservation lost its repair fence.',
            report,
          );
        }
        await activities.insertOne(
          {
            occurred_at: now,
            actor_type: 'system',
            actor_id: 'system:affiliate-poison-repair',
            action: REPAIR_ACTION,
            entity_type: 'affiliate_mint_reservation',
            entity_id: String(fresh._id),
            summary: 'Repaired poisoned auto-adopted affiliate reservation',
            metadata: {
              audit_run_id: auditRunId,
              evidence_plan_hash: evidencePlanHash,
              target_fingerprint: targetFingerprint,
            },
          },
          { session },
        );
        return 'changed';
      });
      if (outcome === 'changed') report.counts.changed += 1;
      else report.counts.racedOrAlreadyRepaired += 1;
      report.postCommitReceipts.push({
        opaqueId: reconciliation.opaqueId(candidate.row._id),
        outcome,
      });
    } catch (error) {
      report.continuationReceipt = continuationReceipt(
        report,
        candidates,
        candidateIndex,
      );
      if (error instanceof PoisonRepairError) {
        error.report = report;
        throw error;
      }
      throw new PoisonRepairError(
        report.counts.changed > 0 || report.counts.racedOrAlreadyRepaired > 0
          ? 'REPAIR_PARTIAL'
          : 'REPAIR_TRANSACTION_FAILED',
        report.counts.changed > 0 || report.counts.racedOrAlreadyRepaired > 0
          ? 'Repair stopped after a partial batch; run a fresh audit before continuing.'
          : 'Repair transaction failed before the batch could continue.',
        report,
      );
    }
  }
  return report;
}

function requiredEnvironmentVariable(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new PoisonRepairError('CONFIG_REQUIRED', `${name} is required.`);
  }
  return value;
}

function sanitizedErrorContext(error) {
  const candidate =
    error && typeof error === 'object' ? error : Object.create(null);
  const name =
    typeof candidate.name === 'string' && candidate.name.trim()
      ? candidate.name.trim()
      : 'unknown';
  const code =
    typeof candidate.code === 'number' || typeof candidate.code === 'string'
      ? String(candidate.code)
      : 'unknown';
  return { name, code };
}

async function cli() {
  const mongoUri = requiredEnvironmentVariable('MONGO_URI');
  const client = new MongoClient(mongoUri, {
    appName: 'gogocash-script-repair-poisoned-affiliate-adoptions',
  });
  try {
    await client.connect();
    const db = client.db();
    const runInTransaction = async (work) => {
      const session = client.startSession();
      try {
        return await session.withTransaction(() => work(session));
      } finally {
        await session.endSession();
      }
    };
    const report = await auditPoisonedAffiliateAdoptions({
      db,
      environment: requiredEnvironmentVariable('QA_ENV'),
      mode: process.env.POISON_REPAIR_MODE,
      batchSize: process.env.POISON_REPAIR_BATCH_SIZE,
      authorization: process.env.REPAIR_AUTHORIZATION,
      confirmation: process.env.CONFIRM_REPAIR_WRITE,
      auditRunId: process.env.AUDIT_RUN_ID,
      approvedEvidencePlanHash: process.env.APPROVED_EVIDENCE_PLAN_HASH,
      approvedTargetFingerprint: process.env.APPROVED_TARGET_FINGERPRINT,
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
  mongoTargetFingerprint,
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
          : 'POISON_REPAIR_FAILED',
      message:
        error instanceof PoisonRepairError
          ? error.message
          : 'Poisoned affiliate adoption audit failed.',
      ...(error instanceof PoisonRepairError && error.report
        ? { report: error.report }
        : {}),
      errorContext,
    };
    process.stderr.write(`${JSON.stringify(safe)}\n`);
    process.exitCode = 1;
  });
}
