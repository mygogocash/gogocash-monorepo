import mongoose from 'mongoose';
import { Logger } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import {
  adminV2MaxCapCurrency,
  adminV2ProgramCapCurrency,
  type AdminV2MaxCapCurrency,
} from '@gogocash/contracts';
import {
  brandIdOf,
  programmeDisplayName,
} from 'src/admin/activity/offer-programme-activity';
import { flagMarketMetadata } from 'src/offer/program-fee-mode';
import { digestOf } from 'src/ops-alert/occurrence-digest';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import {
  loadTermsReplacedAfter,
  type BrandTermsVersionReader,
  type OfferTerms,
} from 'src/withdraw/brand-terms-versions';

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
  // #5438 slice 2: the currency the caps were typed in, once recorded.
  'cap_currency',
  // #5438 slice 3: the partner currency this guard keeps out, once recorded.
  'partner_currency_held',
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
  max_cap: mongoose.trusted({ $not: { $gt: 0 } }),
  upsize_max_cap: mongoose.trusted({ $not: { $gt: 0 } }),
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
  // #5438 slice 2: the caps' own currency once recorded, so a program a
  // dry-run moved is still judged by the currency its caps were typed in.
  const capCurrency = adminV2ProgramCapCurrency(before);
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
  /**
   * #5438 slice 3: on or dry-run, the program carries a held partner
   * currency and the partner now sends one the caps count the same way, so
   * the record is cleared (`settleCapCurrency`).
   */
  clearHeld: boolean;
};

export function planCapCurrencyWrite(
  mode: CapCurrencyGuardMode,
  before: Record<string, unknown> | null | undefined,
  $set: Record<string, unknown>,
): CapCurrencyPlan {
  const unchanged = { $set, guarded: null, wouldHold: null, clearHeld: false };
  // #5438 slice 3 (review round 1, M1): a held partner currency is a record
  // of what `1` keeps out. A sync that writes a currency clears it whenever
  // nothing is kept: off and dry-run never keep one, and `1` keeps none when
  // the partner sends a currency the caps count the same way again.
  const writesOverRecord =
    Boolean(before) &&
    before?.partner_currency_held != null &&
    Object.prototype.hasOwnProperty.call($set, 'currency');
  if (mode === 'off') return { ...unchanged, clearHeld: writesOverRecord };
  const change = capCurrencySwitchOf(before, $set);
  if (!change || !before) {
    return { ...unchanged, clearHeld: writesOverRecord };
  }
  if (mode === 'dry-run') {
    return {
      $set,
      guarded: null,
      wouldHold: programHasCap({ ...before, ...$set }) ? change : null,
      clearHeld: writesOverRecord,
    };
  }
  const { currency: _guarded, ...rest } = $set;
  return { $set: rest, guarded: change, wouldHold: null, clearHeld: false };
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
  /**
   * #5438 slice 3: `1` only. The program's held-currency record. Its entry
   * and its email are each claimed on the record before they are written
   * (`entry_at`, `reported_at`), so each comes once per change
   * (`reportHeldCapCurrencies`, review round 3, L1). `entryDone` and
   * `emailDone` say an earlier run already claimed one.
   */
  record?: {
    currency: string;
    kept: string;
    entryDone?: boolean;
    emailDone?: boolean;
  };
};

type CapCurrencyWriter = {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): PromiseLike<{ matchedCount?: number } | null | undefined>;
};

/**
 * #5438 slice 3: the partner currency a capped program was kept out of, as
 * the guard stores it on the program (`partner_currency_held`): the
 * partner's code, the program's own code it kept (both `''` when blank),
 * and when it was first kept. The program page offers a one-step accept
 * from it (`adminV2PartnerCurrencyHeldOf`), and the guard reports a change
 * once, when it first records it.
 */
export const PARTNER_CURRENCY_HELD_FIELD = 'partner_currency_held';

/** A Mongo filter on the stored currency: a missing one reads as null. */
function storedCurrencyFilter(value: unknown): unknown {
  return value === undefined ? null : value;
}

/**
 * After the sync's own write: the compare-and-set that writes a guarded
 * currency only while the program has no cap, on the write's session. Each
 * program the guard kept or would keep is added to `held`, for
 * `reportHeldCapCurrencies` once the run is saved. Returns the currency this
 * step wrote, for the commercial history (`{}` when none).
 *
 * #5438 slice 3: a program the guard keeps (on) records the partner's
 * currency on itself (`partner_currency_held`), only while it still has the
 * currency the sync read and has not recorded this change already; only a
 * program that records it is added to `held`, so the change-history entry
 * and the ops email come once per change, not once per run. A program that
 * takes the partner's currency, or whose partner sends a currency the caps
 * count the same way again (`plan.clearHeld`), clears the record.
 */
export async function settleCapCurrency(
  offers: CapCurrencyWriter,
  plan: CapCurrencyPlan,
  before: Record<string, unknown> | null | undefined,
  held: HeldCapCurrency[],
  session?: ClientSession,
): Promise<Record<string, unknown>> {
  if (!before) return {};
  const options = session ? { session } : {};
  const program = { ...before, ...plan.$set };
  if (plan.clearHeld) {
    await offers.updateOne(
      { _id: before._id },
      { $unset: { [PARTNER_CURRENCY_HELD_FIELD]: 1 } },
      options,
    );
  }
  if (plan.wouldHold) {
    // #5438 slice 2: dry-run saves the partner's currency, so the program
    // records the currency its caps were typed in. The purchase hold, and
    // its dry-run log, then judge a purchase by the caps, not by the
    // currency the partner moved the program to.
    const first = await recordCapCurrency(
      offers,
      before,
      plan.wouldHold,
      options,
    );
    if (isNewChange(plan.wouldHold, first)) {
      held.push({ mode: 'dry-run', program, change: plan.wouldHold });
    }
    return {};
  }
  if (!plan.guarded) return {};
  const written = await offers.updateOne(
    { _id: before._id, ...PROGRAM_HAS_NO_CAP_FILTER },
    {
      $set: { currency: plan.guarded.partnerCurrency },
      // No cap is left to describe, and nothing is held.
      $unset: {
        [CAP_CURRENCY_FIELD]: 1,
        [PARTNER_CURRENCY_HELD_FIELD]: 1,
      },
    },
    options,
  );
  if ((written?.matchedCount ?? 0) > 0) {
    return { currency: plan.guarded.partnerCurrency };
  }
  const first = await recordCapCurrency(offers, before, plan.guarded, options);
  const { from, to } = plan.guarded;
  // Review round 3, L1: one entry per program per run, however many feed
  // rows name it.
  const id = String(before._id ?? '');
  if (held.some((entry) => String(entry.program._id ?? '') === id)) return {};
  // A program a dry-run or an off sync already moved to the partner's
  // currency (slice 2, N4): its caps keep the old one, but there is no
  // partner currency to accept, so it gets no record, and it is reported
  // once, when its caps' currency is first recorded.
  if (from === to) {
    if (first) held.push({ mode: 'on', program, change: plan.guarded });
    return {};
  }
  const recorded = await offers.updateOne(
    {
      _id: before._id,
      currency: storedCurrencyFilter(before.currency),
      $nor: [
        {
          [`${PARTNER_CURRENCY_HELD_FIELD}.currency`]: to,
          [`${PARTNER_CURRENCY_HELD_FIELD}.kept`]: from,
        },
      ],
    },
    {
      $set: {
        [PARTNER_CURRENCY_HELD_FIELD]: {
          currency: to,
          kept: from,
          since: new Date(),
        },
      },
    },
    options,
  );
  // Review round 1, L7, and round 3, L1 and L2: a change recorded by an
  // earlier run comes back until both its history entry (`entry_at`) and
  // its email (`reported_at`) are out; each is written once.
  const stored = before[PARTNER_CURRENCY_HELD_FIELD] as
    Record<string, unknown> | null | undefined;
  const isNew = (recorded?.matchedCount ?? 0) > 0;
  const sameRecord =
    stored != null && stored.currency === to && stored.kept === from;
  const entryDone = !isNew && sameRecord && stored.entry_at != null;
  const emailDone = !isNew && sameRecord && stored.reported_at != null;
  if (isNew || (sameRecord && !(entryDone && emailDone))) {
    held.push({
      mode: 'on',
      program,
      change: plan.guarded,
      record: { currency: to, kept: from, entryDone, emailDone },
    });
  }
  return {};
}

/** #5438 slice 2: the program field that records the caps' currency. */
const CAP_CURRENCY_FIELD = 'cap_currency';

/**
 * #5438 slice 2: record the currency a capped program's caps were typed in,
 * once (a recorded one is the truth and is never replaced here). Only an
 * admin cap save clears or replaces it (AdminService `updateOffer`, and the
 * one-step accept).
 */
async function recordCapCurrency(
  offers: CapCurrencyWriter,
  before: Record<string, unknown>,
  change: CapCurrencySwitch,
  options: Record<string, unknown>,
): Promise<boolean> {
  const written = await offers.updateOne(
    {
      _id: before._id,
      [CAP_CURRENCY_FIELD]: mongoose.trusted({ $in: [null] }),
    },
    { $set: { [CAP_CURRENCY_FIELD]: change.capCurrency } },
    options,
  );
  return (written?.matchedCount ?? 0) > 0;
}

/**
 * Review round 2, N4: a program a dry-run (or an off sync) already moved to
 * the partner's currency, while its caps keep the old one, is still a switch
 * on every later run. It is reported once, when its caps' currency is first
 * recorded, not on every run: the partner sending the program's own
 * currency again is no new change.
 */
function isNewChange(change: CapCurrencySwitch, firstRecord: boolean): boolean {
  return change.from !== change.to || firstRecord;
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
 * #5438 slice 2: the brand terms history the purchase hold reads, as the
 * purchase-terms stamp reads it (`stampPurchaseTermsSnapshot`): the reader
 * and BRAND_TERMS_HISTORY_FROM (null is off).
 */
export type CapCurrencyHistory = {
  reader: BrandTermsVersionReader;
  from: Date | null;
};

function purchaseTimeOf(value: unknown): Date | null {
  const at =
    value instanceof Date
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? new Date(value)
        : null;
  return at && Number.isFinite(at.getTime()) ? at : null;
}

/**
 * The Max cap in force at the purchase, and its currency, when a later admin
 * save replaced it (the history covers the purchase and a version took
 * effect after it). Null otherwise: the live caps are in force. A history
 * read that fails is null too, as the stamp then saves the live terms.
 */
async function offerCapInForce(
  history: CapCurrencyHistory | undefined,
  purchase: Record<string, unknown>,
  offer: { source: string; offerId: number },
): Promise<OfferTerms | null> {
  if (!history?.from) return null;
  const purchasedAt = purchaseTimeOf(purchase.datetime_conversion);
  if (!purchasedAt || purchasedAt.getTime() < history.from.getTime()) {
    return null;
  }
  try {
    const replaced = await loadTermsReplacedAfter(history.reader, {
      purchasedAt,
      offer,
    });
    return replaced.offer;
  } catch (error) {
    logger.warn(
      `cap_currency_history_read_failed reason=${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
    return null;
  }
}

/**
 * #5438 slice 2: whether a partner purchase falls in another cap currency
 * from the caps that pay it, or null.
 *
 * - The program is every catalogue row of the purchase's own network with
 *   its offer id (an Involve row may have no source), read as the payout's
 *   join reads it. The payout takes the first row it finds, so one row with
 *   a mismatch is enough.
 * - The caps' currency is the one they were typed in
 *   (`adminV2ProgramCapCurrency`: recorded on the program once a sync kept
 *   or moved its currency, else the program's currency), not the currency
 *   the partner last sent (review round 1, M1).
 * - With BRAND_TERMS_HISTORY_FROM set and an admin save after the purchase,
 *   the purchase is paid on the Max cap that save replaced
 *   (`stampPurchaseTermsSnapshot`), so that cap and its recorded currency
 *   are compared (review round 1, M2). A version written before #5438 has no
 *   currency: the live caps' currency is used for it. The upsize Max cap
 *   stays live, as in the stamp.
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
  history?: CapCurrencyHistory,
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
        source: mongoose.trusted({
          $in: source === 'involve' ? ['involve', null] : [source],
        }),
      },
      { currency: 1, cap_currency: 1, max_cap: 1, upsize_max_cap: 1 },
    )
    .lean()) as Record<string, unknown>[];
  if (!programs || programs.length === 0) return null;
  const inForce = await offerCapInForce(history, purchase, {
    source,
    offerId,
  });
  const purchaseCapCurrency = adminV2MaxCapCurrency(purchase.currency);
  for (const program of programs) {
    const liveCapCurrency = adminV2ProgramCapCurrency(program);
    const baseCap = inForce ? inForce.max_cap : program.max_cap;
    const baseCapCurrency = inForce?.cap_currency ?? liveCapCurrency;
    if (isCap(baseCap) && baseCapCurrency !== purchaseCapCurrency) {
      return { capCurrency: baseCapCurrency, purchaseCapCurrency };
    }
    if (
      isCap(program.upsize_max_cap) &&
      liveCapCurrency !== purchaseCapCurrency
    ) {
      return { capCurrency: liveCapCurrency, purchaseCapCurrency };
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

type HeldMark = 'entry_at' | 'reported_at';

/**
 * Review round 3, L1: the marks on a program's held-currency record. A
 * `claim` sets `entry_at` or `reported_at` only where none is set, and says
 * whether this run took it; only a claimed entry is written and only a
 * claimed change is emailed, so a mark that cannot be saved never sends or
 * writes a change twice. A `release` takes this run's claim back after a
 * failed write or send, so a later run owes it again. A claim whose answer is
 * lost is released too, in case it landed. A run that stops between a claim
 * and its write loses that entry or email: once is preferred to twice, as
 * the ops-alert ledger prefers it.
 */
function heldMarks(offers: CapCurrencyWriter, now: Date) {
  const recordOf = (entry: HeldCapCurrency) => ({
    _id: entry.program._id,
    [`${PARTNER_CURRENCY_HELD_FIELD}.currency`]: entry.record?.currency,
    [`${PARTNER_CURRENCY_HELD_FIELD}.kept`]: entry.record?.kept,
  });
  const failed = (
    what: string,
    entry: HeldCapCurrency,
    mark: HeldMark,
    error: unknown,
  ) =>
    logger.warn(
      `cap_currency_held_not_${what} offer=${String(entry.program._id ?? '')} mark=${mark} reason=${
        error instanceof Error ? error.name : 'UnknownError'
      }`,
    );
  const release = async (entry: HeldCapCurrency, mark: HeldMark) => {
    try {
      await offers.updateOne(
        { ...recordOf(entry), [`${PARTNER_CURRENCY_HELD_FIELD}.${mark}`]: now },
        { $unset: { [`${PARTNER_CURRENCY_HELD_FIELD}.${mark}`]: 1 } },
      );
    } catch (error) {
      failed('released', entry, mark, error);
    }
  };
  const claim = async (
    entry: HeldCapCurrency,
    mark: HeldMark,
  ): Promise<boolean> => {
    try {
      const written = await offers.updateOne(
        {
          ...recordOf(entry),
          [`${PARTNER_CURRENCY_HELD_FIELD}.${mark}`]: mongoose.trusted({
            $in: [null],
          }),
        },
        { $set: { [`${PARTNER_CURRENCY_HELD_FIELD}.${mark}`]: now } },
      );
      return (written?.matchedCount ?? 0) > 0;
    } catch (error) {
      failed('marked', entry, mark, error);
      await release(entry, mark);
      return false;
    }
  };
  return { claim, release };
}

/**
 * Once the run is saved: one log line and one change-history entry per
 * program the guard kept or would keep, and one ops email for the run. Best
 * effort, like the sync's own history (#3982): it never throws, so a record
 * that cannot be saved is logged and never fails the sync. A `1` record's
 * entry and email are each claimed on the record first (`heldMarks`), so
 * each goes once per change; the email lists only the changes this run
 * claimed it for.
 */
export async function reportHeldCapCurrencies(
  activity: CatalogueActivityWriter | undefined,
  opsAlerts: OpsAlertService | undefined,
  input: {
    source: CapCurrencySource;
    actor: CatalogueActor;
    held: readonly HeldCapCurrency[];
    now: Date;
    /**
     * #5438 slice 3 (review round 1, L7; round 3, L1): claims each `1`
     * record's entry and email before writing them, and releases a claim
     * whose write or send failed, so it is tried again next run. Without it
     * nothing is marked.
     */
    offers?: CapCurrencyWriter;
  },
): Promise<void> {
  if (input.held.length === 0) return;
  const partner = partnerName(input.source);
  const marks = input.offers ? heldMarks(input.offers, input.now) : null;
  for (const entry of input.held) {
    const { mode, program, change } = entry;
    const id = String(program._id ?? '');
    logger.warn(
      `cap_currency_held mode=${mode} source=${input.source} offer=${id} ` +
        `kept=${change.from || 'blank'} partner=${change.to || 'blank'}`,
    );
    // Round 3, L2: an earlier run saved this change's entry.
    if (entry.record?.entryDone) continue;
    // Round 3, L1: the entry is claimed before it is written, so a mark
    // that cannot be saved never writes it twice. With no activity writer
    // there is nothing to wait for: the claim alone marks it done.
    if (entry.record && marks && !(await marks.claim(entry, 'entry_at'))) {
      continue;
    }
    if (!activity) continue;
    const name = programmeDisplayName(program);
    const kept = shownCurrency(change.from, change.capCurrency);
    const sent = shownCurrency(change.to, change.partnerCapCurrency);
    const summary =
      mode === 'on'
        ? `${partner} sync kept ${name} in ${kept}: the partner now sends ${sent}, and the program has a cap. To accept it, type the caps again in ${change.partnerCapCurrency} on the program page · Partner sync`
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
      if (entry.record && marks) await marks.release(entry, 'entry_at');
    }
  }
  // Round 3, L1 (a): the email is owed on its own mark, whatever happened
  // to the entry, and a change whose email is out is left out of it.
  const owed: HeldCapCurrency[] = [];
  for (const entry of input.held) {
    if (entry.record?.emailDone) continue;
    if (entry.record && marks && !(await marks.claim(entry, 'reported_at'))) {
      continue;
    }
    owed.push(entry);
  }
  if (owed.length === 0) return;
  const emailed = await alertHeldCapCurrencies(opsAlerts, partner, {
    ...input,
    held: owed,
  });
  if (emailed || !marks) return;
  for (const entry of owed) {
    if (entry.record) await marks.release(entry, 'reported_at');
  }
}

async function alertHeldCapCurrencies(
  opsAlerts: OpsAlertService | undefined,
  partner: string,
  input: {
    source: CapCurrencySource;
    held: readonly HeldCapCurrency[];
    now: Date;
  },
): Promise<boolean> {
  // No email channel wired: nothing to wait for.
  if (!opsAlerts) return true;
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
    const result = await opsAlerts.dispatch({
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
    // Review round 3, L2: only a confirmed send (or no email set up at
    // all) counts. A failed send keeps its ledger claim for the day, so a
    // same-day retry answers `skipped_duplicate` without sending: that is
    // not out, and the first run of the next UTC day, a new occurrence,
    // sends it.
    const status = (result as { status?: unknown } | undefined)?.status;
    return status === 'sent' || status === 'skipped_not_configured';
  } catch (error) {
    logger.warn(
      `cap currency ops alert failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return false;
  }
}
