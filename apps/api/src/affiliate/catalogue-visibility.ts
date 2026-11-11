import mongoose from 'mongoose';
import { Logger } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';

import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import type { PartnerHiddenReason } from 'src/offer/schemas/offer.schema';
import {
  brandIdOf,
  diffOfferProgrammeFields,
  offerProgrammeActivityMetadata,
  PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS,
  partnerSyncCommercialSummary,
  partnerSyncHideSummary,
  partnerSyncReturnSummary,
  programmeDisplayName,
} from 'src/admin/activity/offer-programme-activity';

import type { PartnerFeedBaseline } from './schemas/partner-feed-baseline.schema';

/**
 * #3112 S1 and S2: hiding a programme the partner dropped, and bringing it
 * back.
 *
 * Owner decision (2 Oct 2026), "What to build":
 *  - "Short-list guard: refuse to hide anything when the list is under ~80% of
 *    the last good run; alert instead."
 *  - "Save why a brand was hidden; bring it back automatically when the
 *    partner lists it again and its link opens the shop; send the "returned"
 *    email."
 *
 * The pure parts (the guard verdict, the saved-reason fields) live here so the
 * Involve sync, the Optimise sync and the auto-return cannot disagree.
 */

/** "under ~80% of the last good run", as a whole percent (no float maths). */
const SHORT_LIST_MIN_PERCENT = 80;

/** Who hid or returned a programme. A sync or a probe is `system`. */
export type CatalogueActor = {
  type: 'admin' | 'system';
  id: string;
  label: string;
};

/** The partner networks whose catalogue sync hides missing programmes. */
export type CatalogueSweepSource = 'involve' | 'optimise';

export function catalogueSyncActor(
  source: CatalogueSweepSource,
): CatalogueActor {
  return {
    type: 'system',
    id: `catalogue-sync:${source}`,
    label: `${source === 'involve' ? 'Involve' : 'Optimise'} catalogue sync`,
  };
}

/**
 * The saved reasons the partner's own listing answers: `partner_dropped` and
 * `link_paused`. The auto-return brings one of these back once the partner lists
 * the programme again and its link opens the shop. It also returns a mint-circuit
 * hide (`mint_failures`, `brand-mint-circuit.ts`), but only once that circuit is
 * no longer open (#4108), so that reason is not in this list. A hide with no saved
 * reason is never returned, because nothing says why it was hidden: a row hidden
 * before #3112 has none, and neither does an admin's PATCH hide.
 */
export const AUTO_RETURN_HIDDEN_REASONS: readonly PartnerHiddenReason[] = [
  'partner_dropped',
  'link_paused',
];

/**
 * The saved-reason fields, written with the hide itself. `wasLive` is whether
 * the row was customer-live (`ACTIVE_OFFER_FILTER`) just before this hide (#4108
 * N1). Only `true` lets the auto-return skip an unanswered cashback question and
 * a missing rules record. Partner terms or rules that prohibit cashback, and a
 * missing member rate, still keep the row hidden. Only hides recorded from this
 * release carry the marker.
 */
export function partnerHiddenFields(
  reason: PartnerHiddenReason,
  actor: CatalogueActor,
  now: Date,
  wasLive: boolean,
): Record<string, unknown> {
  return {
    partner_hidden_reason: reason,
    partner_hidden_at: now,
    partner_hidden_by_type: actor.type,
    partner_hidden_by_id: actor.id.slice(0, 128),
    partner_hidden_by_label: actor.label.slice(0, 320),
    partner_hidden_was_live: wasLive,
  };
}

/** Clears the saved reason, and the was-live marker, when a programme comes back. */
export const PARTNER_HIDDEN_CLEARED = {
  partner_hidden_reason: null,
  partner_hidden_at: null,
  partner_hidden_by_type: null,
  partner_hidden_by_id: null,
  partner_hidden_by_label: null,
  partner_hidden_was_live: null,
} as const;

/** Plain-words reason for emails and the audit trail. */
function hiddenReasonLabel(reason: unknown): string {
  switch (reason) {
    case 'partner_dropped':
      return 'the partner no longer lists it';
    case 'link_paused':
      return 'its link reaches a pause page, not the shop';
    case 'mint_failures':
      return 'shopping links kept failing to generate';
    default:
      return 'no reason was saved';
  }
}

export type FeedRefusal =
  'feed_incomplete' | 'short_list' | 'baseline_unavailable';

export type FeedAllowed = {
  hide: true;
  feedCount: number;
  baselineCount: number | null;
};

export type FeedRefused = {
  hide: false;
  why: FeedRefusal;
  feedCount: number;
  baselineCount: number | null;
  minimumCount: number | null;
};

export type FeedVerdict = FeedAllowed | FeedRefused;

/** The guard refused this run's hide. */
export function isFeedRefused(verdict: FeedVerdict): verdict is FeedRefused {
  return verdict.hide === false;
}

function wholeCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

/** The smallest list the guard accepts against `baselineCount`. */
export function shortListMinimum(baselineCount: number): number {
  return Math.ceil((baselineCount * SHORT_LIST_MIN_PERCENT) / 100);
}

/**
 * May this run hide the programmes its list does not have?
 *
 *  - A list the sync knows is cut short (it hit its page budget) never hides.
 *  - With a last good run on record, a list under 80% of it never hides.
 *  - With no good run on record yet (the first run after release), the list
 *    hides as before and becomes the baseline.
 *  - When the baseline store cannot be read, nothing hides: the guard fails
 *    closed rather than letting a broken list through unchecked.
 */
export function shortListVerdict(input: {
  feedCount: number;
  feedComplete: boolean;
  baselineCount: number | null;
  baselineUnavailable?: boolean;
}): FeedVerdict {
  const feedCount = Math.max(0, Math.trunc(input.feedCount));
  const baselineCount = wholeCount(input.baselineCount);
  const minimumCount =
    baselineCount === null ? null : shortListMinimum(baselineCount);
  if (input.baselineUnavailable) {
    return {
      hide: false,
      why: 'baseline_unavailable',
      feedCount,
      baselineCount: null,
      minimumCount: null,
    };
  }
  if (!input.feedComplete) {
    return {
      hide: false,
      why: 'feed_incomplete',
      feedCount,
      baselineCount,
      minimumCount,
    };
  }
  if (minimumCount !== null && feedCount < minimumCount) {
    return {
      hide: false,
      why: 'short_list',
      feedCount,
      baselineCount,
      minimumCount,
    };
  }
  return { hide: true, feedCount, baselineCount };
}

const logger = new Logger('CatalogueVisibility');

/**
 * The last good list size for `source`. `unavailable` when there is no store
 * or it cannot be read, so the caller refuses to hide.
 */
export async function readFeedBaseline(
  model: Model<PartnerFeedBaseline> | undefined,
  source: CatalogueSweepSource,
): Promise<{ count: number | null; unavailable: boolean }> {
  if (!model) return { count: null, unavailable: true };
  try {
    const doc = await model
      .findOne({ _id: source })
      .lean<{ last_good_count?: unknown } | null>()
      .exec();
    return { count: wholeCount(doc?.last_good_count), unavailable: false };
  } catch (error) {
    logger.error(
      `Short-list guard: could not read the ${source} baseline: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { count: null, unavailable: true };
  }
}

/**
 * Saves the run's outcome. A good run becomes the new baseline; a refused run
 * is recorded beside it and never replaces it. Never throws: a lost write only
 * means the next run compares against an older good run.
 */
export async function recordFeedVerdict(
  model: Model<PartnerFeedBaseline> | undefined,
  source: CatalogueSweepSource,
  verdict: FeedVerdict,
  now: Date,
): Promise<void> {
  if (!model) return;
  if (isFeedRefused(verdict) && verdict.why === 'baseline_unavailable') return;
  const $set = isFeedRefused(verdict)
    ? {
        last_refused_count: verdict.feedCount,
        last_refused_at: now,
        last_refused_why: verdict.why,
      }
    : { last_good_count: verdict.feedCount, last_good_at: now };
  try {
    await model.updateOne({ _id: source }, { $set }, { upsert: true }).exec();
  } catch (error) {
    logger.error(
      `Short-list guard: could not save the ${source} run: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** One programme a hide or a return changed. */
export type CatalogueVisibilityRow = {
  _id: Types.ObjectId;
  offer_id?: number;
  source?: string | null;
  name: string;
  /** #3982: brand change history joins on this. */
  brand_id?: string | null;
  /**
   * It was serving customers before the change (approved, on, cashback
   * allowed). Absent when the caller did not load those fields.
   */
  live?: boolean;
  /**
   * A return that passed only because the was-live tolerance skipped the
   * missing rules record or the unanswered cashback question (#4108 N1).
   */
  unreviewed?: boolean;
};

type SweepCandidate = {
  _id: Types.ObjectId;
  offer_id?: number;
  source?: string | null;
  brand_id?: unknown;
  offer_name?: string;
  offer_name_display?: string;
  status?: string;
  disabled?: boolean;
  cashback_allowed?: boolean | null;
};

/** Brand history wording (#3982): Involve Asia / Optimise, not the actor id. */
function partnerSyncDisplayName(actor: CatalogueActor): string {
  if (actor.id === 'catalogue-sync:involve') return 'Involve Asia';
  if (actor.id === 'catalogue-sync:optimise') return 'Optimise';
  return actor.label;
}

export function catalogueRowName(row: {
  offer_name_display?: unknown;
  offer_name?: unknown;
  offer_id?: unknown;
}): string {
  for (const value of [row.offer_name_display, row.offer_name]) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return String(row.offer_id ?? 'unnamed programme');
}

/** It was serving customers before a change: on, approved and cashback allowed. */
function wasServing(
  row: Pick<SweepCandidate, 'disabled' | 'status' | 'cashback_allowed'>,
): boolean {
  return (
    row.disabled !== true &&
    row.status !== 'pending_review' &&
    row.status !== 'rejected' &&
    row.cashback_allowed !== false
  );
}

/**
 * Hides the programmes `filter` matches (the sync's missing-from-feed rule),
 * saving why on the ones this run hides.
 *
 * Three writes, in this order:
 *  1. the rows the partner no longer lists that are not hidden yet and are
 *     customer-live when the write lands (`ACTIVE_OFFER_FILTER`) get `patch`
 *     plus the saved reason, marked `partner_hidden_was_live: true`, so the
 *     reason and its date describe this hide and never overwrite an older one;
 *  2. the other rows the partner no longer lists that are not hidden yet, which
 *     were not live when step 1 landed, get the same write marked
 *     `partner_hidden_was_live: false`. A row that turns live between the two
 *     steps is marked false: the strict side (#4108 N1);
 *  3. every matched row gets `patch` alone, exactly as before #3112, so a
 *     row already hidden keeps its sync stamp fresh and its original reason.
 *
 * Returns the rows steps 1 and 2 could hide, for the audit trail and the email.
 */
export async function hideProgrammesMissingFromFeed(input: {
  offerModel: Model<any>;
  filter: Record<string, unknown>;
  patch: Record<string, unknown>;
  actor: CatalogueActor;
  now: Date;
  session?: ClientSession;
}): Promise<CatalogueVisibilityRow[]> {
  // Writes carry the session only when there is one, so the old sweep's
  // call is exactly what it was before #3112.
  const extra = input.session ? [{ session: input.session }] : [];
  const newlyHidden = (await input.offerModel
    .find(
      {
        ...input.filter,
        partner_availability: mongoose.trusted({ $ne: 'unavailable' }),
      },
      '_id offer_id source brand_id offer_name offer_name_display status disabled cashback_allowed',
      ...extra,
    )
    .lean()) as SweepCandidate[] | undefined;
  const rows = Array.isArray(newlyHidden) ? newlyHidden : [];
  if (rows.length > 0) {
    const ids = rows.map((row) => row._id);
    await input.offerModel.updateMany(
      { _id: mongoose.trusted({ $in: ids }), ...ACTIVE_OFFER_FILTER },
      {
        $set: {
          ...input.patch,
          ...partnerHiddenFields(
            'partner_dropped',
            input.actor,
            input.now,
            true,
          ),
        },
      },
      ...extra,
    );
    await input.offerModel.updateMany(
      {
        _id: mongoose.trusted({ $in: ids }),
        partner_availability: mongoose.trusted({ $ne: 'unavailable' }),
      },
      {
        $set: {
          ...input.patch,
          ...partnerHiddenFields(
            'partner_dropped',
            input.actor,
            input.now,
            false,
          ),
        },
      },
      ...extra,
    );
  }
  await input.offerModel.updateMany(
    input.filter,
    { $set: input.patch },
    ...extra,
  );
  return rows.map((row) => ({
    _id: row._id,
    offer_id: row.offer_id,
    source: row.source ?? null,
    brand_id: brandIdOf(row),
    name: catalogueRowName(row),
    live: wasServing(row),
  }));
}

/** The slice of `AdminActivityService` the audit trail needs. */
export type CatalogueActivityWriter = {
  append(input: {
    actor_type: 'admin' | 'system';
    actor_id: string;
    actor_label: string;
    action: string;
    entity_type: string;
    entity_id?: string;
    summary: string;
    metadata?: Record<string, unknown>;
    occurred_at?: Date;
  }): Promise<void>;
};

/**
 * One `admin_activity_events` row per programme hidden or returned, written
 * after the change committed. Best effort per row: the who, when and why are
 * already saved on the programme itself in the same write as the hide, so a
 * failed audit append is logged rather than failing the sync.
 */
export async function auditCatalogueVisibility(
  activity: CatalogueActivityWriter | undefined,
  input: {
    kind: 'hidden' | 'returned';
    reason: PartnerHiddenReason;
    actor: CatalogueActor;
    rows: readonly CatalogueVisibilityRow[];
    now: Date;
  },
): Promise<void> {
  if (!activity || input.rows.length === 0) return;
  const action =
    input.kind === 'hidden'
      ? 'catalogue.brand_hidden'
      : 'catalogue.brand_returned';
  const display = partnerSyncDisplayName(input.actor);
  for (const row of input.rows) {
    // #3982 Brand change history wording. Reason stays in metadata for export.
    const summary =
      input.kind === 'hidden'
        ? partnerSyncHideSummary({ actorLabel: display, program: row.name })
        : partnerSyncReturnSummary({
            actorLabel: display,
            program: row.name,
          });
    const brandId = row.brand_id ?? null;
    try {
      await activity.append({
        actor_type: input.actor.type,
        actor_id: input.actor.id,
        actor_label: input.actor.label,
        action,
        entity_type: 'offer',
        entity_id: String(row._id),
        summary,
        occurred_at: input.now,
        metadata: {
          reason: input.reason,
          reason_label: hiddenReasonLabel(input.reason),
          source: row.source ?? 'involve',
          offer_id: row.offer_id ?? null,
          was_live: row.live ?? null,
          ...(brandId ? { brand_id: brandId, subject_ids: [brandId] } : {}),
          ...(input.kind === 'returned'
            ? { unreviewed: row.unreviewed === true }
            : {}),
        },
      });
    } catch (error) {
      logger.error(
        `Catalogue ${input.kind} audit not saved for ${String(row._id)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

/**
 * #3982 — when a partner sync rewrites commercial fields on a stored
 * programme, append one system activity row with before/after. Best effort:
 * a failed append is logged and never fails the sync.
 */
export async function auditPartnerSyncCommercialChange(
  activity: CatalogueActivityWriter | undefined,
  input: {
    actor: CatalogueActor;
    before: Record<string, unknown> | null | undefined;
    afterPatch: Record<string, unknown>;
    now: Date;
  },
): Promise<void> {
  if (!activity || !input.before) return;
  const before = input.before;
  const after = { ...before, ...input.afterPatch };
  const changes = diffOfferProgrammeFields(
    before,
    after,
    PARTNER_SYNC_COMMERCIAL_AUDIT_FIELDS,
  );
  if (changes.length === 0) return;
  const program = programmeDisplayName(before);
  const brandId = brandIdOf(before);
  const display = partnerSyncDisplayName(input.actor);
  try {
    await activity.append({
      actor_type: input.actor.type,
      actor_id: input.actor.id,
      actor_label: input.actor.label,
      action: 'offer.partner_sync.updated',
      entity_type: 'offer',
      entity_id: String(before._id ?? ''),
      summary: partnerSyncCommercialSummary({
        actorLabel: display,
        program,
        changes,
        currency: after.currency ?? before.currency,
      }),
      occurred_at: input.now,
      metadata: offerProgrammeActivityMetadata({
        brandId,
        changes,
        extra: {
          source: before.source ?? null,
          offer_id: before.offer_id ?? null,
        },
      }),
    });
  } catch (error) {
    logger.error(
      `Partner sync commercial audit not saved for ${String(before._id)}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
