import { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import {
  adminV2MaxCapCurrency,
  type AdminV2MaxCapCurrency,
} from '@gogocash/contracts';
import {
  brandIdOf,
  programmeDisplayName,
} from 'src/admin/activity/offer-programme-activity';
import { flagMarketMetadata } from 'src/offer/program-fee-mode';
import { digestOf } from 'src/ops-alert/occurrence-digest';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import type {
  CatalogueActivityWriter,
  CatalogueActor,
} from './catalogue-visibility';

/**
 * #5438 (founder decision C, 4 Nov 2026): a partner sync keeps a capped
 * program's currency.
 *
 * A program's Max cap (`max_cap`) and upsize Max cap (`upsize_max_cap`) are
 * bare numbers. The admin types them in THB on a THB or blank program and in
 * USD on any other (`adminV2MaxCapCurrency`, #2849, #4365), and the payout
 * caps each purchase in its own stored currency (THB, or USD for any other).
 * So a sync that moved a program between THB and another currency would
 * leave caps typed in one currency read as the other.
 *
 * - THE RULE. While a program has a cap (either one above 0), no partner
 *   sync may switch its currency between THB and another currency. The sync
 *   keeps the old currency, records it (`offer.partner_sync.currency_held`,
 *   in the brand's change history), and alerts ops
 *   (`ops.affiliate.partner_currency_held`, one email per run). A switch
 *   between two currencies the caps count the same (VND to USD) and a
 *   program with no cap change as before. An admin accepts the change by
 *   re-entering the caps in the new currency.
 * - THE WRITERS. Only the Involve, AccessTrade and Optimise catalogue syncs
 *   write `currency` on a stored program. Every refresh patch (Sync now,
 *   Fetch best, the multi-link rate refresh) carries no currency, and the
 *   Involve single-offer import is insert-only.
 * - THE WRITE. With the switch on, a currency that switches class leaves the
 *   sync's own write. One compare-and-set on the program's row then writes it
 *   only while the program, as stored at that moment, has no cap, so a cap an
 *   admin saves in between keeps the old currency.
 * - THE SWITCH. PROGRAM_CAP_CURRENCY_GUARD_ENABLED, read once per run, fails
 *   closed: only the literal `1` keeps a currency and only the literal
 *   `dry-run` reports; anything else is off, and an off run reads and
 *   writes exactly as before. `dry-run` saves the partner's currency as
 *   before and records and alerts what `1` would keep. Each step is the
 *   founder's go (knowledge/delivery/kill-switches.md).
 * - MONEY. Nothing here changes a cap, a rate or a payout.
 */

const CAP_CURRENCY_GUARD_ENV = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';

export type CapCurrencyGuardMode = 'off' | 'dry-run' | 'on';

/** Fail closed: only the literal `1` is on and only `dry-run` reports. */
export function capCurrencyGuardMode(
  env: NodeJS.Dict<string> = process.env,
): CapCurrencyGuardMode {
  const raw = env[CAP_CURRENCY_GUARD_ENV];
  if (raw === '1') return 'on';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/**
 * The stored fields the guard reads before a partner write: the currency and
 * both caps, and what the record names (the program, its brand, its markets).
 */
export const CAP_CURRENCY_GUARD_FIELDS = [
  '_id',
  'brand_id',
  'offer_name',
  'offer_name_display',
  'source',
  'offer_id',
  'currency',
  'max_cap',
  'upsize_max_cap',
  'countries_iso',
  'countries',
] as const;

export const CAP_CURRENCY_GUARD_SELECT = CAP_CURRENCY_GUARD_FIELDS.join(' ');

/**
 * A cap the payout applies, read as `PROGRAM_HAS_NO_CAP_FILTER` reads it: a
 * number above 0. None, null, 0 or below is no cap.
 */
function isCap(value: unknown): boolean {
  return typeof value === 'number' && value > 0;
}

export function programHasCap(row: Record<string, unknown>): boolean {
  return isCap(row.max_cap) || isCap(row.upsize_max_cap);
}

/** The compare-and-set's filter: neither cap is a number above 0. */
const PROGRAM_HAS_NO_CAP_FILTER = {
  max_cap: { $not: { $gt: 0 } },
  upsize_max_cap: { $not: { $gt: 0 } },
} as const;

/** A partner write that would move a stored program across THB and other. */
export type CapCurrencySwitch = {
  /** The partner's currency, exactly as the sync would write it. */
  partnerCurrency: unknown;
  /** The stored currency, as a code: `''` when blank. */
  from: string;
  /** The partner's currency, as a code: `''` when blank. */
  to: string;
  /** The currency the caps are counted in now. */
  capCurrency: AdminV2MaxCapCurrency;
  /** The one they would be counted in after the switch. */
  partnerCapCurrency: AdminV2MaxCapCurrency;
};

function currencyCode(value: unknown): string {
  return String(value ?? '')
    .trim()
    .toUpperCase();
}

/**
 * The switch a partner `$set` would make to a stored program, or null: a new
 * program (no stored row), a write without `currency`, or a currency the
 * caps count the same way (THB and blank; any two others).
 */
export function capCurrencySwitchOf(
  before: Record<string, unknown> | null | undefined,
  $set: Record<string, unknown>,
): CapCurrencySwitch | null {
  if (!before || !Object.prototype.hasOwnProperty.call($set, 'currency')) {
    return null;
  }
  const capCurrency = adminV2MaxCapCurrency(before.currency);
  const partnerCapCurrency = adminV2MaxCapCurrency($set.currency);
  if (capCurrency === partnerCapCurrency) return null;
  return {
    partnerCurrency: $set.currency,
    from: currencyCode(before.currency),
    to: currencyCode($set.currency),
    capCurrency,
    partnerCapCurrency,
  };
}

/** What one partner write does with the program's currency. */
export type CapCurrencyPlan = {
  /** The `$set` to write. On, it leaves out a currency that switches class. */
  $set: Record<string, unknown>;
  /** On: the switch the compare-and-set writes only while there is no cap. */
  guarded: CapCurrencySwitch | null;
  /** Dry-run: the switch `1` would keep. The write is as before. */
  wouldHold: CapCurrencySwitch | null;
};

export function planCapCurrencyWrite(
  mode: CapCurrencyGuardMode,
  before: Record<string, unknown> | null | undefined,
  $set: Record<string, unknown>,
): CapCurrencyPlan {
  const unchanged = { $set, guarded: null, wouldHold: null };
  if (mode === 'off') return unchanged;
  const change = capCurrencySwitchOf(before, $set);
  if (!change || !before) return unchanged;
  if (mode === 'dry-run') {
    return {
      $set,
      guarded: null,
      wouldHold: programHasCap({ ...before, ...$set }) ? change : null,
    };
  }
  const { currency: _guarded, ...rest } = $set;
  return { $set: rest, guarded: change, wouldHold: null };
}

/**
 * A sync's upsert with the plan applied. Off, dry-run, or with no switch, the
 * update as given. On, a guarded currency moves from `$set` to
 * `$setOnInsert`: a stored program keeps its currency until the
 * compare-and-set, and a program the upsert inserts (one deleted since the
 * guard read it) is still born with the partner's.
 */
export function withCapCurrencyPlan<
  T extends {
    $set: Record<string, unknown>;
    $setOnInsert?: Record<string, unknown>;
  },
>(update: T, plan: CapCurrencyPlan): T {
  if (!plan.guarded) return update;
  return {
    ...update,
    $set: plan.$set,
    $setOnInsert: {
      ...update.$setOnInsert,
      currency: plan.guarded.partnerCurrency,
    },
  };
}

/** A program whose currency the guard kept (on) or would keep (dry-run). */
export type HeldCapCurrency = {
  mode: Exclude<CapCurrencyGuardMode, 'off'>;
  /** The program as the sync's write left it (its caps included). */
  program: Record<string, unknown>;
  change: CapCurrencySwitch;
};

type CapCurrencyWriter = {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): PromiseLike<{ matchedCount?: number } | null | undefined>;
};

/**
 * After the sync's own write: the compare-and-set that writes a guarded
 * currency only while the program has no cap, on the write's session. Each
 * program the guard kept or would keep is added to `held`, for
 * `reportHeldCapCurrencies` once the run is saved. Returns the currency this
 * step wrote, for the commercial history (`{}` when none).
 */
export async function settleCapCurrency(
  offers: CapCurrencyWriter,
  plan: CapCurrencyPlan,
  before: Record<string, unknown> | null | undefined,
  held: HeldCapCurrency[],
  session?: ClientSession,
): Promise<Record<string, unknown>> {
  if (!before) return {};
  const program = { ...before, ...plan.$set };
  if (plan.wouldHold) {
    held.push({ mode: 'dry-run', program, change: plan.wouldHold });
    return {};
  }
  if (!plan.guarded) return {};
  const written = await offers.updateOne(
    { _id: before._id, ...PROGRAM_HAS_NO_CAP_FILTER },
    { $set: { currency: plan.guarded.partnerCurrency } },
    session ? { session } : {},
  );
  if ((written?.matchedCount ?? 0) > 0) {
    return { currency: plan.guarded.partnerCurrency };
  }
  held.push({ mode: 'on', program, change: plan.guarded });
  return {};
}

/**
 * #5438 slice 2: a new purchase whose currency is not the one its program's
 * caps were typed in. `capCurrency` is the caps' (the program's currency,
 * read by `adminV2MaxCapCurrency`); `purchaseCapCurrency` is the one the
 * payout counts the purchase in (THB, or USD for any other currency).
 */
export type CapCurrencyMismatch = {
  capCurrency: AdminV2MaxCapCurrency;
  purchaseCapCurrency: AdminV2MaxCapCurrency;
};

/** The one read `capCurrencyMismatchFor` makes; a Mongoose Offer model fits. */
export type CapCurrencyProgramReader = {
  find(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
  ): { lean(): PromiseLike<unknown[]> };
};

/**
 * #5438 slice 2: whether a partner purchase falls in another cap currency
 * from a capped program it joins, or null.
 *
 * - The program is every catalogue row of the purchase's own network with
 *   its offer id (an Involve row may have no source), read as the payout's
 *   join reads it. Any such row with a cap (`programHasCap`, either cap
 *   above 0) whose currency counts the caps in another currency from the
 *   purchase is a mismatch: the payout takes the first row it finds, so
 *   one is enough.
 * - A purchase on the manual catalogue is never read: its cap is the
 *   click-time snapshot, and the ingest already holds one whose currency is
 *   not the snapshot's (`manual_activation_identity_mismatch`).
 * - A purchase with no usable offer id joins no program, so the payout caps
 *   it with the Fee Structure limit only.
 */
export async function capCurrencyMismatchFor(
  offers: CapCurrencyProgramReader,
  source: string,
  purchase: Record<string, unknown>,
): Promise<CapCurrencyMismatch | null> {
  if (
    purchase.catalog_offer_source === 'manual' ||
    purchase.attribution_source === 'shop_detail_manual'
  ) {
    return null;
  }
  const raw = purchase.offer_id;
  const offerId =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== ''
        ? Number(raw)
        : Number.NaN;
  if (!Number.isSafeInteger(offerId) || offerId <= 0) return null;
  const programs = (await offers
    .find(
      {
        offer_id: offerId,
        source: { $in: source === 'involve' ? ['involve', null] : [source] },
      },
      { currency: 1, max_cap: 1, upsize_max_cap: 1 },
    )
    .lean()) as Record<string, unknown>[];
  const purchaseCapCurrency = adminV2MaxCapCurrency(purchase.currency);
  for (const program of programs ?? []) {
    if (!programHasCap(program)) continue;
    const capCurrency = adminV2MaxCapCurrency(program.currency);
    if (capCurrency !== purchaseCapCurrency) {
      return { capCurrency, purchaseCapCurrency };
    }
  }
  return null;
}

const logger = new Logger('CapCurrencyGuard');

export type CapCurrencySource = 'involve' | 'accesstrade' | 'optimise';

function partnerName(source: CapCurrencySource): string {
  switch (source) {
    case 'accesstrade':
      return 'AccessTrade';
    case 'optimise':
      return 'Optimise';
    default:
      return 'Involve';
  }
}

function shownCurrency(code: string, capCurrency: string): string {
  return code || `no currency (${capCurrency})`;
}

function capOrNull(value: unknown): unknown {
  return value === undefined ? null : value;
}

/**
 * Once the run is saved: one log line and one change-history entry per
 * program the guard kept or would keep, and one ops email for the run. Best
 * effort, like the sync's own history (#3982): it never throws, so a record
 * that cannot be saved is logged and never fails the sync.
 */
export async function reportHeldCapCurrencies(
  activity: CatalogueActivityWriter | undefined,
  opsAlerts: OpsAlertService | undefined,
  input: {
    source: CapCurrencySource;
    actor: CatalogueActor;
    held: readonly HeldCapCurrency[];
    now: Date;
  },
): Promise<void> {
  if (input.held.length === 0) return;
  const partner = partnerName(input.source);
  for (const { mode, program, change } of input.held) {
    const id = String(program._id ?? '');
    logger.warn(
      `cap_currency_held mode=${mode} source=${input.source} offer=${id} ` +
        `kept=${change.from || 'blank'} partner=${change.to || 'blank'}`,
    );
    if (!activity) continue;
    const name = programmeDisplayName(program);
    const kept = shownCurrency(change.from, change.capCurrency);
    const sent = shownCurrency(change.to, change.partnerCapCurrency);
    const summary =
      mode === 'on'
        ? `${partner} sync kept ${name} in ${kept}: the partner now sends ${sent}, and the program has a cap. Re-enter the caps in ${change.partnerCapCurrency} to accept it · Partner sync`
        : `${partner} sync would keep ${name} in ${kept} (dry run): the partner now sends ${sent}, and the program has a cap · Partner sync`;
    const brandId = brandIdOf(program);
    try {
      await activity.append({
        actor_type: input.actor.type,
        actor_id: input.actor.id,
        actor_label: input.actor.label,
        action: 'offer.partner_sync.currency_held',
        entity_type: 'offer',
        entity_id: id,
        summary,
        occurred_at: input.now,
        metadata: {
          dry_run: mode === 'dry-run',
          source: program.source ?? input.source,
          offer_id: program.offer_id ?? null,
          currency_kept: change.from,
          partner_currency: change.to,
          cap_currency: change.capCurrency,
          partner_cap_currency: change.partnerCapCurrency,
          max_cap: capOrNull(program.max_cap),
          upsize_max_cap: capOrNull(program.upsize_max_cap),
          ...flagMarketMetadata(program),
          ...(brandId ? { brand_id: brandId, subject_ids: [brandId] } : {}),
        },
      });
    } catch (error) {
      logger.error(
        `cap_currency_held_not_saved offer=${id} reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }
  await alertHeldCapCurrencies(opsAlerts, partner, input);
}

async function alertHeldCapCurrencies(
  opsAlerts: OpsAlertService | undefined,
  partner: string,
  input: {
    source: CapCurrencySource;
    held: readonly HeldCapCurrency[];
    now: Date;
  },
): Promise<void> {
  if (!opsAlerts) return;
  // A run is held or dry-run as a whole: the switch is read once per run.
  const dryRun = input.held.some(({ mode }) => mode === 'dry-run');
  const ids = input.held.map(({ program }) => String(program._id ?? ''));
  const day = input.now.toISOString().slice(0, 10);
  const reference = digestOf([
    `cap-currency:${input.source}:${dryRun ? 'dry_run' : 'held'}:${day}`,
    ...ids,
  ]);
  // The email splits `items` on commas, so no comma may sit inside one.
  const items = input.held
    .map(({ program, change }) =>
      `${programmeDisplayName(program).replace(/,/g, ' ')}: caps in ${
        change.capCurrency
      } while the partner sends ${change.to || 'no currency'}`.trim(),
    )
    .join(', ');
  try {
    await opsAlerts.dispatch({
      event: 'ops.affiliate.partner_currency_held',
      occurrenceId: reference,
      vars: {
        partner,
        count: String(input.held.length),
        reason: dryRun ? 'dry_run' : 'held',
        items,
        reference,
      },
      batchSize: input.held.length,
    });
  } catch (error) {
    logger.warn(
      `cap currency ops alert failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
