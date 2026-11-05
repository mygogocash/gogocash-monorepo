import { Logger } from '@nestjs/common';

import type { AdminV2ProgramFeeMode } from '@gogocash/contracts';
import {
  activityGeoMetadata,
  HQ_ACCESS,
  tokensFromOffer,
} from 'src/admin/scope/admin-geo-scope';

import {
  type MemberRateCheck,
  type MemberRateOfferRow,
  memberRateCheck,
  resolveMemberRateFeePercent,
} from './member-rate-rule';

/**
 * #4969 (BE-26 fee): a program's Manual GoGoCash fee, which a partner resync
 * keeps.
 *
 * Founder decision (1 Nov 2026), option A: "Manual" means members get exactly
 * the rate the admin types. A partner resync never overwrites it, and ops are
 * flagged when the partner's new rate puts the typed rate above the
 * member-rate limit.
 *
 * - THE MODE. `Offer.fee_mode` is `auto` or `manual`; a program that never
 *   saved one is `auto`. Only the admin program save writes it
 *   (`PATCH /admin/update-offer/:id`, `programFeeModePatch`), whatever the
 *   switch: no reader acts on it while the switch is off.
 * - THE SWITCH. PROGRAM_MANUAL_FEE_ENABLED, read on every call, fails closed:
 *   only the literal `1` is on. While on, no partner sync or refresh writes a
 *   program's member rate (`commission_store`; `affiliate-commercial-sync.ts`),
 *   the bulk Impact import keeps a Manual program's typed rate
 *   (`brand.service.ts`, `member_rate_kept`), and every partner write that
 *   changes a Manual program's partner rate is checked against the limit
 *   (`flagManualMemberRateAfterPartnerSync`): the Involve, AccessTrade,
 *   Optimise and Impact catalogue syncs, the multi-link rate refresh, Sync
 *   now, Fetch best and the bulk Impact import. A writer that skipped the
 *   check would hide the change from the next sync, which compares against
 *   the rate that writer already saved.
 * - THE LIMIT is the one member-rate rule (`member-rate-rule.ts`): partner x
 *   (1 - Fee Structure fee), cut to 2 decimals on the digits, never rounded.
 *   The flag is the rule's own activity entry,
 *   `offer.member_rate.above_partner`, the one an admin save above the limit
 *   writes, so the brand page, the audit and the flag cannot disagree.
 * - MONEY. Nothing here changes a stored rate or a payout. A purchase still
 *   pays the partner's payout x (1 - fee), capped and cut (#3106).
 */

const PROGRAM_MANUAL_FEE_ENABLED_ENV = 'PROGRAM_MANUAL_FEE_ENABLED';

/** Fail closed: only the literal `1` turns the Manual fee on. */
export function isProgramManualFeeEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[PROGRAM_MANUAL_FEE_ENABLED_ENV] === '1';
}

/** Whether the stored program is Manual. Anything but `manual` is Auto. */
function isManualFeeProgram(
  row: { fee_mode?: unknown } | null | undefined,
): boolean {
  return row?.fee_mode === 'manual';
}

/**
 * The stored fields the resync flag reads: the mode, the typed member rates,
 * the partner rate, and the program's markets (the entry's market, so an
 * admin limited to that country sees it). A sync's before-read selects them.
 */
export const PROGRAM_FEE_FLAG_FIELDS = [
  'fee_mode',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
  'countries_iso',
  'countries',
] as const;

/**
 * The admin program save's fee mode, the same on both write paths
 * (`updateOfferLegacy`, `updateOfferWithIntegrity`). A save that sends no
 * mode leaves the stored one.
 */
export function programFeeModePatch(update: {
  fee_mode?: AdminV2ProgramFeeMode;
}): { fee_mode?: AdminV2ProgramFeeMode } {
  return update.fee_mode !== undefined ? { fee_mode: update.fee_mode } : {};
}

/** Partner rates compare by their stored labels, in order. */
function samePartnerRates(before: unknown, after: unknown): boolean {
  return JSON.stringify(before ?? null) === JSON.stringify(after ?? null);
}

/**
 * The member-rate check a partner resync leaves on a Manual program, when it
 * flags: the write changes the partner rate (`commissions`) and a typed rate
 * is now above the limit. Null otherwise: an Auto program, a write with no
 * new partner rate, or rates still within the limit. Pure.
 *
 * `afterPatch` is what the sync writes; the program after the write is the
 * stored row with it applied. While the switch is on the sync writes no
 * member rate, so the typed one is what is checked.
 */
export function manualMemberRateAfterPartnerSync(input: {
  before: Record<string, unknown>;
  afterPatch: Record<string, unknown>;
  feePercent: number;
}): MemberRateCheck | null {
  const { before, afterPatch } = input;
  if (!isManualFeeProgram(before)) return null;
  if (!Object.prototype.hasOwnProperty.call(afterPatch, 'commissions')) {
    return null;
  }
  if (samePartnerRates(before.commissions, afterPatch.commissions)) {
    return null;
  }
  const after = { ...before, ...afterPatch } as MemberRateOfferRow;
  const check = memberRateCheck(after, input.feePercent);
  return check.above_partner ? check : null;
}

/** The activity writer the flag needs; AdminActivityService fits. */
type ManualFeeFlagWriter = {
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

const logger = new Logger('ProgramManualFee');

/** The Fee Structure singleton read; a Mongoose FeeRate model fits. */
type FeeStructureReader = {
  findOne: () => { lean: () => PromiseLike<unknown> };
};

/**
 * Fee Structure's `system` percent for the resync flag, read once per sync
 * run, with the member-rate rule's 30% fallback when no fee row is usable.
 * Undefined while the switch is off, so an off run reads nothing more than
 * before. A sync wired without the Fee Structure model, or a read that
 * fails, logs and flags nothing rather than guess a fee; it never throws, so
 * the flag cannot fail the sync it follows.
 */
export async function manualFeeFlagPercent(
  feeRates: FeeStructureReader | undefined,
): Promise<number | undefined> {
  if (!isProgramManualFeeEnabled()) return undefined;
  if (!feeRates) {
    logger.error('manual_fee_flag_skipped reason=no_fee_structure_model');
    return undefined;
  }
  try {
    const row = (await feeRates.findOne().lean()) as {
      system?: unknown;
    } | null;
    return resolveMemberRateFeePercent(row?.system);
  } catch (error) {
    logger.error(
      `manual_fee_flag_skipped reason=fee_read_failed (${
        error instanceof Error ? error.name : 'UnknownError'
      })`,
    );
    return undefined;
  }
}

/** The program read the flag's before needs; a Mongoose Offer model fits. */
type ManualFeeFlagProgramReader = {
  findOne(filter: Record<string, unknown>): {
    select(fields: string): { lean(): PromiseLike<unknown> };
  };
};

/** Who the program is, and every field the flag reads. */
const PROGRAM_FEE_FLAG_BEFORE_SELECT = [
  '_id',
  'brand_id',
  'source',
  'offer_id',
  ...PROGRAM_FEE_FLAG_FIELDS,
].join(' ');

/**
 * The program a partner write is about to replace, read by the write's own
 * filter just before the write, as the flag's before. A copy loaded when a
 * run began goes stale while the run works through its programs: the
 * multi-link refresh and the daily catalogue run both start at 05:00
 * Bangkok, and an admin can set a program to Manual mid-run, so a stale
 * copy flags one partner change twice, or never. Null while the switch is
 * off (no fee: nothing is read), without a model, for a program that is
 * gone, or when the read fails: that logs and never throws, so the write
 * goes on.
 */
export async function manualFeeFlagBefore(
  offers: ManualFeeFlagProgramReader | undefined,
  filter: Record<string, unknown>,
  feePercent: number | undefined,
): Promise<Record<string, unknown> | null> {
  if (!offers || feePercent === undefined) return null;
  try {
    const row = await offers
      .findOne(filter)
      .select(PROGRAM_FEE_FLAG_BEFORE_SELECT)
      .lean();
    return (row as Record<string, unknown> | null) ?? null;
  } catch (error) {
    logger.error(
      `manual_fee_flag_skipped reason=before_read_failed (${
        error instanceof Error ? error.name : 'UnknownError'
      })`,
    );
    return null;
  }
}

/**
 * The entry's `metadata.market`: the program's markets, read as the
 * admin-save flag reads them (`activityGeoMetadata`), one code or a list. A
 * country-scoped admin sees an activity row only when it carries their
 * market; a worldwide program carries none and stays HQ only. No
 * `scope_kind`: a partner write has no admin scope of its own.
 */
export function flagMarketMetadata(
  before: Record<string, unknown>,
): Record<string, unknown> {
  const { scope_kind: _noAdminScope, ...market } = activityGeoMetadata(
    tokensFromOffer({
      countries_iso: Array.isArray(before.countries_iso)
        ? before.countries_iso.filter(
            (code): code is string => typeof code === 'string',
          )
        : null,
      countries: typeof before.countries === 'string' ? before.countries : null,
    }),
    HQ_ACCESS,
  );
  return market;
}

/**
 * Which write brought the partner's new rate: a partner sync or refresh
 * (scheduled, or an admin's Sync now or Fetch best), or the Impact CSV import.
 */
type ManualFeeFlagTrigger = 'partner_sync' | 'impact_bulk_csv';

/** What `flagManualMemberRateAfterPartnerSync` checks after one partner write. */
export type ManualFeeFlagInput = {
  actor: { type: 'admin' | 'system'; id: string; label: string };
  before: Record<string, unknown> | null | undefined;
  afterPatch: Record<string, unknown>;
  /** Fee Structure's `system` percent; undefined reads nothing. */
  feePercent: number | undefined;
  now: Date;
  /** Defaults to `partner_sync`. */
  trigger?: ManualFeeFlagTrigger;
};

/**
 * #5466: whether `flagManualMemberRateAfterPartnerSync` can flag after this
 * write at all: the switch is on, the run read a fee, and the program was
 * Manual before the write. A writer inside a transaction keeps only these
 * until its commit, so a run over the whole catalogue holds a handful.
 */
export function mayFlagManualMemberRate(
  input: Pick<ManualFeeFlagInput, 'before' | 'feePercent'>,
): boolean {
  return (
    input.feePercent !== undefined &&
    isProgramManualFeeEnabled() &&
    isManualFeeProgram(input.before)
  );
}

/**
 * Flags a Manual program in the activity log after a partner write whose new
 * partner rate puts a typed rate above the limit: one
 * `offer.member_rate.above_partner` entry, the rule's own flag, naming the
 * sync, the fee, the limit and each value above it, under the brand's change
 * history (`brand_id`, `subject_ids`). Best effort, like the sync's own
 * commercial history (#3982): it never throws, so a row it cannot read or an
 * entry that cannot be saved is logged and never fails the write it follows.
 * Records nothing while the switch is off, without a fee or a stored program,
 * or when nothing is above the limit. It never changes a rate.
 */
export async function flagManualMemberRateAfterPartnerSync(
  activity: ManualFeeFlagWriter | undefined,
  input: ManualFeeFlagInput,
): Promise<void> {
  if (!activity || !input.before || input.feePercent === undefined) return;
  if (!isProgramManualFeeEnabled()) return;
  const before = input.before;
  try {
    const check = manualMemberRateAfterPartnerSync({
      before,
      afterPatch: input.afterPatch,
      feePercent: input.feePercent,
    });
    if (!check) return;
    const brandId =
      before.brand_id == null || before.brand_id === ''
        ? null
        : String(before.brand_id);
    await activity.append({
      actor_type: input.actor.type,
      actor_id: input.actor.id,
      actor_label: input.actor.label,
      action: 'offer.member_rate.above_partner',
      entity_type: 'offer',
      entity_id: String(before._id ?? ''),
      summary: `The partner's new rate puts the Manual member rate above partner x ${check.member_share_percent}% (${check.status})`,
      occurred_at: input.now,
      metadata: {
        trigger: input.trigger ?? 'partner_sync',
        fee_mode: 'manual',
        source: before.source ?? null,
        offer_id: before.offer_id ?? null,
        ...flagMarketMetadata(before),
        ...(brandId ? { brand_id: brandId, subject_ids: [brandId] } : {}),
        fee_percent: check.fee_percent,
        status: check.status,
        percent_ceiling: check.percent_ceiling,
        amount_ceilings: check.amount_ceilings,
        findings: check.findings
          .filter((finding) => finding.ceiling !== null)
          .map(({ field, member, ceiling }) => ({ field, member, ceiling })),
      },
    });
  } catch (error) {
    logger.error(
      `manual_fee_flag_not_saved offer=${String(before._id)} reason=${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
  }
}
