/**
 * #3131 — give stored rejected orders a reason type.
 *
 * Ingest types a rejected order as it is written. Orders rejected before that
 * have no type, and a re-read does not add one: the lifecycle treats a re-read
 * with the same status and amounts as a duplicate and writes nothing. The
 * member list already types those rows on read, so members are not waiting on
 * this; it is for the stored field the team counts reasons from.
 *
 * `--include-other` also re-types rows stored as `other`, for after the team
 * has mapped notes on the admin list (a mapping only types orders ingested
 * after it is saved).
 *
 * It reads the partner's own code and status word from `raw`, as ingest does
 * (#3131 S1). It does not read the reason text (`raw.rejectionReason`):
 * orders stored before #3131 S1 never saved it as a note, so they are typed
 * by their code and status word only. `--include-other` also re-types stored
 * Optimise and AccessTrade orders that were typed `other`.
 *
 * Writes nothing unless `apply` is set. Each write is a single
 * `$set: { rejection_reason_type }`, guarded on the status and the type the
 * row was read with, so a row whose status moved since the read is skipped
 * rather than typed. It never reads or writes a status, an amount or a payout.
 * Idempotent: a finished run selects nothing new on the next pass.
 */
import {
  classifyRejectionReason,
  REJECTED_CONVERSION_STATUSES,
  type ConversionRejectionReasonType,
} from 'src/common/conversion-rejection-reason';
import { notASyntheticPayoutFilter } from 'src/withdraw/synthetic-payout-conversion';

import type {
  RejectionNoteOverrides,
  RejectionReasonService,
} from './rejection-reason.service';

export type RejectionReasonBackfillOptions = {
  apply: boolean;
  includeOther: boolean;
};

export function parseRejectionReasonBackfillOptions(
  argv: readonly string[],
): RejectionReasonBackfillOptions {
  // `--dry-run` beats `--apply`: a contradictory command must not resolve to
  // the writing reading.
  return {
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
    includeOther: argv.includes('--include-other'),
  };
}

/**
 * The rows this backfill may touch. Statuses are matched exactly, as ingest
 * stores them; a legacy padded or mixed-case status is left alone (the member
 * list still types it on read). Payouts GoGoCash minted are never typed.
 */
export function rejectionReasonBackfillFilter(
  options: Pick<RejectionReasonBackfillOptions, 'includeOther'>,
) {
  return {
    conversion_status: { $in: [...REJECTED_CONVERSION_STATUSES] },
    ...notASyntheticPayoutFilter,
    // `null` matches a missing field too.
    rejection_reason_type: options.includeOther
      ? { $in: [null, 'other'] }
      : null,
  };
}

export type RejectionReasonBackfillRow = {
  _id: unknown;
  conversion_id?: unknown;
  conversion_status?: unknown;
  affiliate_remarks?: unknown;
  rejection_reason_type?: unknown;
  source?: unknown;
  raw?: unknown;
};

export type RejectionReasonBackfillStore = {
  streamCandidates(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): AsyncIterable<RejectionReasonBackfillRow>;
  stampReasonType(
    filter: Record<string, unknown>,
    reasonType: ConversionRejectionReasonType,
  ): Promise<{ modifiedCount?: number }>;
};

export type RejectionReasonBackfillConversionModel = {
  find(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): { lean(): { cursor(): AsyncIterable<RejectionReasonBackfillRow> } };
  updateOne(
    filter: Record<string, unknown>,
    update: { $set: { rejection_reason_type: ConversionRejectionReasonType } },
  ): Promise<{ modifiedCount?: number }>;
};

export type RejectionReasonBackfillReport = {
  mode: 'apply' | 'dry_run';
  include_other: boolean;
  scanned: number;
  unchanged: number;
  /** Rows typed (apply) or that would be typed (dry run), per type. */
  typed: Partial<Record<ConversionRejectionReasonType, number>>;
  /** Apply only: rows whose status or type moved after the read. */
  skipped_changed: number;
  /** Distinct notes the rules could not sort. Queued for the team on apply. */
  unmapped_notes: number;
  errors: number;
};

export async function runRejectionReasonBackfill(
  deps: {
    store: RejectionReasonBackfillStore;
    rejectionReasons: Pick<
      RejectionReasonService,
      'loadOverrides' | 'queueUnmapped'
    >;
  },
  options: RejectionReasonBackfillOptions,
): Promise<RejectionReasonBackfillReport> {
  const report: RejectionReasonBackfillReport = {
    mode: options.apply ? 'apply' : 'dry_run',
    include_other: options.includeOther,
    scanned: 0,
    unchanged: 0,
    typed: {},
    skipped_changed: 0,
    unmapped_notes: 0,
    errors: 0,
  };
  const overrides: RejectionNoteOverrides =
    await deps.rejectionReasons.loadOverrides();
  const unmappedKeys = new Set<string>();

  const cursor = deps.store.streamCandidates(
    rejectionReasonBackfillFilter(options),
    {
      _id: 1,
      conversion_id: 1,
      conversion_status: 1,
      affiliate_remarks: 1,
      rejection_reason_type: 1,
      source: 1,
      'raw.status': 1,
      'raw.conversion_status': 1,
      'raw.rejectionCode': 1,
    },
  );

  for await (const row of cursor) {
    report.scanned += 1;
    const classified = classifyRejectionReason({
      note: row.affiliate_remarks,
      status: row.conversion_status,
      overrides,
      source: row.source,
      raw: row.raw,
    });
    if (classified.unmapped && classified.noteKey) {
      unmappedKeys.add(classified.noteKey);
    }
    const storedType =
      typeof row.rejection_reason_type === 'string'
        ? row.rejection_reason_type
        : null;
    if (storedType === classified.type) {
      report.unchanged += 1;
      continue;
    }
    if (!options.apply) {
      report.typed[classified.type] = (report.typed[classified.type] ?? 0) + 1;
      continue;
    }
    try {
      const result = await deps.store.stampReasonType(
        {
          _id: row._id,
          conversion_status: row.conversion_status,
          rejection_reason_type: storedType,
        },
        classified.type,
      );
      if (result.modifiedCount === 1) {
        report.typed[classified.type] =
          (report.typed[classified.type] ?? 0) + 1;
      } else {
        report.skipped_changed += 1;
      }
      if (classified.unmapped && classified.noteKey) {
        await deps.rejectionReasons.queueUnmapped({
          noteKey: classified.noteKey,
          sampleNote:
            typeof row.affiliate_remarks === 'string'
              ? row.affiliate_remarks.trim()
              : '',
          source:
            typeof row.source === 'string' && row.source
              ? row.source
              : 'involve',
          conversionId: row.conversion_id,
        });
      }
    } catch {
      report.errors += 1;
    }
  }

  report.unmapped_notes = unmappedKeys.size;
  return report;
}
