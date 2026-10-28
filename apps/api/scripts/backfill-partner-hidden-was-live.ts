/**
 * #4108 follow-up: give programmes hidden by the old catalogue code the
 * `partner_hidden_was_live` mark the new hide writes.
 *
 * Why. The auto-return lets a programme that was customer-live before its
 * automatic hide come back without a programme rules record and with the
 * "Partner allows cashback" question unanswered (#4108 N1). It reads that from
 * `partner_hidden_was_live`, which only hides from #4108 on write; a missing
 * mark reads as "was not live", the strict side. Production ran the old code
 * until `ae232743c` (28 Oct 2026), and its 05:00 daily run that morning hid 11
 * live Involve brands with a saved reason but no mark. Every live programme
 * still has the cashback question unanswered, so the auto-return would refuse
 * all 11 (CASHBACK_ALLOWED_UNANSWERED) even when Involve lists them again.
 *
 * Evidence, not inference. Most automatic hides also wrote one
 * `admin_activity_events` row (action `catalogue.brand_hidden`, entity_type
 * `offer`, entity_id = the programme id). Only the catalogue syncs and the
 * catalogue-wide pause-page check recorded a true or false `metadata.was_live`
 * on it, saying whether the programme was serving members just before the
 * hide. For the catalogue sync's hides the old code computed it with the same
 * test the new hide uses for the mark (not disabled, not pending review or
 * rejected, cashback not refused). This script copies that recorded value onto
 * the programme, and nothing else.
 *
 * Matching. An audit row belongs to the current hide when it names the same
 * programme and reason and was written no earlier than `partner_hidden_at` and
 * at most WAS_LIVE_AUDIT_WINDOW_MS later. The old Involve sync took
 * `partner_hidden_at` when its write started and stamped the audit after the
 * write committed, so its audit is seconds to about a minute later. The other
 * old hides (pause page, mint circuit, Optimise) stamped both with the same
 * time, so the two can be equal. A programme with no matching audit row, with
 * no true/false `was_live` on it, or with matching rows that disagree is listed
 * and left as it is.
 *
 * Run in the api container over `railway ssh` (the dry run is the default and
 * writes nothing):
 *
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/backfill-partner-hidden-was-live.ts
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/backfill-partner-hidden-was-live.ts --apply --confirm-target=<hosts>/<database>
 *
 * The dry run prints the target to confirm. Each write is one guarded
 * `updateOne` that lands only while the programme is still hidden for the same
 * reason since the same time and still has no mark, so a re-run changes
 * nothing and a programme returned or re-hidden since the read is left alone.
 * The apply run prints one APPLIED line per write that landed.
 *
 * Undo: for the APPLIED lines only, `$unset` `partner_hidden_was_live` with the
 * same guard: `{ _id, partner_availability: 'unavailable',
 * partner_hidden_reason, partner_hidden_at }` taken from each line. That
 * restores the strict checks only for programmes not yet returned; it does not
 * undo a return the auto-return already made.
 */
import 'dotenv/config';
import { MongoClient, type ObjectId } from 'mongodb';
import {
  PARTNER_HIDDEN_REASONS,
  type PartnerHiddenReason,
} from '../src/offer/schemas/offer.schema';
import { describeMongoTarget, redactSecrets } from './read-only-audit-cli';

export const WAS_LIVE_AUDIT_ACTION = 'catalogue.brand_hidden';
// The audit is never earlier than the hide's own time: equal for most old hides, seconds to about a minute later for the Involve sync. This bounds how much later.
export const WAS_LIVE_AUDIT_WINDOW_MS = 30 * 60 * 1000;

export const WAS_LIVE_BACKFILL_FILTER = {
  partner_availability: 'unavailable',
  partner_hidden_reason: { $in: [...PARTNER_HIDDEN_REASONS] },
  partner_hidden_was_live: { $exists: false },
};

export type MarkerlessHiddenRow = {
  _id: ObjectId | string;
  offer_id?: number | null;
  source?: string | null;
  offer_name?: string | null;
  offer_name_display?: string | null;
  partner_hidden_reason: PartnerHiddenReason;
  partner_hidden_at?: Date | null;
};

export type HiddenAuditRow = {
  entity_id?: string | null;
  occurred_at?: Date | null;
  metadata?: { reason?: unknown; was_live?: unknown } | null;
};

export type WasLiveSkipReason =
  'no_hidden_at' | 'no_audit' | 'audit_without_was_live' | 'conflicting_audits';

export type WasLiveDecision =
  | { kind: 'set'; row: MarkerlessHiddenRow; wasLive: boolean }
  | { kind: 'skip'; row: MarkerlessHiddenRow; why: WasLiveSkipReason };

export type WasLiveBackfillCollections = {
  offers: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<MarkerlessHiddenRow[]> };
    updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ): Promise<{ modifiedCount: number }>;
  };
  activity: {
    find(
      filter: Record<string, unknown>,
      options: { projection: Record<string, 1> },
    ): { toArray(): Promise<HiddenAuditRow[]> };
  };
};

export type WasLiveBackfillReport = {
  selected: number;
  setTrue: number;
  setFalse: number;
  skipped: Record<WasLiveSkipReason, number>;
  changedSinceRead: number;
  applied: boolean;
};

const CONFIRM_TARGET_FLAG = '--confirm-target=';

export function parseWasLiveBackfillArgs(argv: readonly string[]): {
  apply: boolean;
  confirmTarget: string | null;
} {
  const apply = argv.includes('--apply') && !argv.includes('--dry-run');
  const flag = argv.find((arg) => arg.startsWith(CONFIRM_TARGET_FLAG));
  return {
    apply,
    confirmTarget:
      flag === undefined ? null : flag.slice(CONFIRM_TARGET_FLAG.length),
  };
}

function isFiniteDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

export function auditMatchesHide(
  row: MarkerlessHiddenRow,
  audit: HiddenAuditRow,
): boolean {
  if (
    !isFiniteDate(row.partner_hidden_at) ||
    !isFiniteDate(audit.occurred_at)
  ) {
    return false;
  }
  if (audit.entity_id !== String(row._id)) return false;
  if (audit.metadata?.reason !== row.partner_hidden_reason) return false;
  const gapMs = audit.occurred_at.getTime() - row.partner_hidden_at.getTime();
  return gapMs >= 0 && gapMs <= WAS_LIVE_AUDIT_WINDOW_MS;
}

export function planWasLiveBackfill(
  rows: readonly MarkerlessHiddenRow[],
  audits: readonly HiddenAuditRow[],
): WasLiveDecision[] {
  return rows.map((row): WasLiveDecision => {
    if (!isFiniteDate(row.partner_hidden_at)) {
      return { kind: 'skip', row, why: 'no_hidden_at' };
    }
    const matching = audits.filter((audit) => auditMatchesHide(row, audit));
    if (matching.length === 0) return { kind: 'skip', row, why: 'no_audit' };
    const flags = matching
      .map((audit) => audit.metadata?.was_live)
      .filter((value): value is boolean => typeof value === 'boolean');
    if (flags.length === 0) {
      return { kind: 'skip', row, why: 'audit_without_was_live' };
    }
    if (flags.includes(true) && flags.includes(false)) {
      return { kind: 'skip', row, why: 'conflicting_audits' };
    }
    return { kind: 'set', row, wasLive: flags.includes(true) };
  });
}

export function wasLiveUpdate(
  decision: Extract<WasLiveDecision, { kind: 'set' }>,
): { filter: Record<string, unknown>; update: Record<string, unknown> } {
  const { row, wasLive } = decision;
  return {
    filter: {
      _id: row._id,
      partner_availability: 'unavailable',
      partner_hidden_reason: row.partner_hidden_reason,
      partner_hidden_at: row.partner_hidden_at,
      partner_hidden_was_live: { $exists: false },
    },
    update: { $set: { partner_hidden_was_live: wasLive } },
  };
}

export function assertApplyTarget(
  uri: string,
  confirmTarget: string | null,
): string {
  const target = describeMongoTarget(uri);
  if (!target) {
    throw new Error('MONGO_URI could not be read safely; refusing to apply.');
  }
  if (!target.database) {
    throw new Error(
      'Apply requires MONGO_URI to name its database explicitly.',
    );
  }
  const label = `${target.hosts.join(',')}/${target.database}`;
  if (confirmTarget !== label) {
    throw new Error(`Apply requires --confirm-target=${label}.`);
  }
  return label;
}

function orDash(value: unknown): string {
  return value === null || value === undefined || value === ''
    ? '-'
    : String(value);
}

function programmeName(row: MarkerlessHiddenRow): string {
  for (const candidate of [row.offer_name_display, row.offer_name]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return String(row.offer_id ?? row._id);
}

function isoOrDash(value: unknown): string {
  return isFiniteDate(value) ? value.toISOString() : '-';
}

function describeDecision(decision: WasLiveDecision): string {
  const { row } = decision;
  const head =
    decision.kind === 'set'
      ? `SET was_live=${decision.wasLive}`
      : `SKIP ${decision.why}`;
  return [
    head,
    String(row._id),
    `offer_id=${orDash(row.offer_id)}`,
    `source=${orDash(row.source)}`,
    `reason=${row.partner_hidden_reason}`,
    `hidden_at=${isoOrDash(row.partner_hidden_at)}`,
    `name=${JSON.stringify(programmeName(row))}`,
  ].join(' ');
}

export async function runWasLiveBackfill(input: {
  collections: WasLiveBackfillCollections;
  apply: boolean;
  log: (line: string) => void;
}): Promise<WasLiveBackfillReport> {
  const { collections, apply, log } = input;
  const rows = await collections.offers
    .find(WAS_LIVE_BACKFILL_FILTER, {
      projection: {
        _id: 1,
        offer_id: 1,
        source: 1,
        offer_name: 1,
        offer_name_display: 1,
        partner_hidden_reason: 1,
        partner_hidden_at: 1,
      },
    })
    .toArray();
  log(`markerless hidden programmes: ${rows.length}`);

  const skipped: Record<WasLiveSkipReason, number> = {
    no_hidden_at: 0,
    no_audit: 0,
    audit_without_was_live: 0,
    conflicting_audits: 0,
  };
  if (rows.length === 0) {
    return {
      selected: 0,
      setTrue: 0,
      setFalse: 0,
      skipped,
      changedSinceRead: 0,
      applied: apply,
    };
  }

  const audits = await collections.activity
    .find(
      {
        action: WAS_LIVE_AUDIT_ACTION,
        entity_type: 'offer',
        entity_id: { $in: rows.map((row) => String(row._id)) },
      },
      {
        projection: {
          entity_id: 1,
          occurred_at: 1,
          'metadata.reason': 1,
          'metadata.was_live': 1,
        },
      },
    )
    .toArray();

  const decisions = planWasLiveBackfill(rows, audits);
  for (const decision of decisions) {
    log(describeDecision(decision));
    if (decision.kind === 'skip') skipped[decision.why] += 1;
  }

  let setTrue = 0;
  let setFalse = 0;
  let changedSinceRead = 0;
  for (const decision of decisions) {
    if (decision.kind !== 'set') continue;
    if (apply) {
      // One write at a time, in order. The guard makes each write a no-op
      // when the programme changed since the read.
      const { filter, update } = wasLiveUpdate(decision);
      const result = await collections.offers.updateOne(filter, update);
      if (result.modifiedCount !== 1) {
        changedSinceRead += 1;
        log(
          `UNCHANGED ${String(decision.row._id)}: it changed since the read; left as it is`,
        );
        continue;
      }
      log(
        `APPLIED ${String(decision.row._id)} was_live=${decision.wasLive} reason=${decision.row.partner_hidden_reason} hidden_at=${isoOrDash(decision.row.partner_hidden_at)}`,
      );
    }
    if (decision.wasLive) setTrue += 1;
    else setFalse += 1;
  }

  const totalSkipped = Object.values(skipped).reduce(
    (sum, count) => sum + count,
    0,
  );
  log(
    apply
      ? `applied: set was_live=true on ${setTrue}, was_live=false on ${setFalse}; unchanged since read ${changedSinceRead}; skipped ${totalSkipped}`
      : `dry run: would set was_live=true on ${setTrue}, was_live=false on ${setFalse}; skipped ${totalSkipped}`,
  );
  return {
    selected: rows.length,
    setTrue,
    setFalse,
    skipped,
    changedSinceRead,
    applied: apply,
  };
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }
  const { apply, confirmTarget } = parseWasLiveBackfillArgs(
    process.argv.slice(2),
  );
  const log = (line: string) =>
    console.log(`[backfill-partner-hidden-was-live] ${line}`);

  const described = describeMongoTarget(uri);
  log(
    `target: ${
      described
        ? `${described.hosts.join(',')}/${described.database ?? '(default database)'}`
        : 'unreadable MONGO_URI'
    }`,
  );
  if (apply) assertApplyTarget(uri, confirmTarget);
  log(`mode: ${apply ? 'apply' : 'dry run (writes nothing)'}`);

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    if (described?.database && db.databaseName !== described.database) {
      throw new Error('Connected database does not match MONGO_URI.');
    }
    const report = await runWasLiveBackfill({
      collections: {
        offers: db.collection('offers'),
        activity: db.collection('admin_activity_events'),
      },
      apply,
      log,
    });
    if (!apply && report.setTrue + report.setFalse > 0) {
      log('to apply: rerun with --apply --confirm-target=<the target above>');
    }
  } finally {
    await client.close();
  }
}

// Only run when executed directly, so the spec can import the helpers.
if (require.main === module) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      '[backfill-partner-hidden-was-live] failed:',
      redactSecrets(message, process.env.MONGO_URI ?? ''),
    );
    process.exit(1);
  });
}
