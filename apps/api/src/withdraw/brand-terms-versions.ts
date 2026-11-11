import mongoose from 'mongoose';
import {
  adminV2ProgramCapCurrency,
  type AdminV2MaxCapCurrency,
} from '@gogocash/contracts';

/**
 * #3106 — the dated history of the brand terms (owner rule 1, 2 Oct 2026:
 * the terms that apply to an order are the ones in force at the purchase
 * time).
 *
 * Every admin save that moves a money term appends one record to
 * `brand_terms_versions`: the Fee Structure % and global Max cap
 * (`fee_structure`), or one brand's Max cap and member rate (`offer`). A
 * record is never updated or deleted. It names the values the save replaced
 * (`before`), the values it set (`after`), when it took effect
 * (`effective_from`, the save time) and who saved it.
 *
 * The ingest stamp (`stampPurchaseTermsSnapshot`) reads the FIRST record that
 * took effect after the partner's purchase time: its `before` values are the
 * terms that were in force when the member bought. With no such record the
 * live terms were in force, and the stamp saves them exactly as before.
 */

export const BRAND_TERMS_SCOPES = ['fee_structure', 'offer'] as const;
export type BrandTermsScope = (typeof BRAND_TERMS_SCOPES)[number];

/** The Fee Structure terms: `system` (fee %) and `max_cap` (global cap). */
export type FeeStructureTerms = {
  fee_percent: number | null;
  global_max_cap: number | null;
};

/**
 * One brand's terms. `max_cap` is the stored number: above 0 is On, 0 or
 * below is Off (the global cap applies), null is none. `member_rate` is
 * `commission_store`. #5438: `cap_currency` is the currency the Max cap was
 * typed in (`adminV2ProgramCapCurrency`), or null when the save did not read
 * the program's currency (and in every version written before #5438).
 */
export type OfferTerms = {
  max_cap: number | null;
  member_rate: number | null;
  cap_currency?: AdminV2MaxCapCurrency | null;
};

type TermsChange<T> = { before: T; after: T };

type OfferTermsSource = {
  max_cap?: unknown;
  commission_store?: unknown;
  currency?: unknown;
  cap_currency?: unknown;
};

/**
 * #5438: the cap currency of a stored program, or null when the document
 * the caller read has no `currency` (a projection that left it out).
 */
function capCurrencyOfDoc(doc: OfferTermsSource): AdminV2MaxCapCurrency | null {
  const recorded = doc.cap_currency === 'THB' || doc.cap_currency === 'USD';
  if (!recorded && typeof doc.currency !== 'string') return null;
  return adminV2ProgramCapCurrency(doc);
}

function capCurrencyOfTerms(value: unknown): AdminV2MaxCapCurrency | null {
  return value === 'THB' || value === 'USD' ? value : null;
}

function termsNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function feeStructureTermsOf(raw: unknown): FeeStructureTerms {
  const doc = (raw ?? {}) as Record<string, unknown>;
  return {
    fee_percent: termsNumber(doc.fee_percent),
    global_max_cap: termsNumber(doc.global_max_cap),
  };
}

export function offerTermsOf(raw: unknown): OfferTerms {
  const doc = (raw ?? {}) as Record<string, unknown>;
  return {
    max_cap: termsNumber(doc.max_cap),
    member_rate: termsNumber(doc.member_rate),
    cap_currency: capCurrencyOfTerms(doc.cap_currency),
  };
}

/**
 * What a Fee Structure save does to the terms: the stored singleton
 * (`before`, null when none) merged with the `$set` fields it writes. Null
 * when neither the fee % nor the global Max cap moves.
 */
export function feeStructureTermsChange(
  before: Record<string, unknown> | null | undefined,
  update: Record<string, unknown>,
): TermsChange<FeeStructureTerms> | null {
  const stored = before ?? {};
  const merged = { ...stored, ...update };
  const was: FeeStructureTerms = {
    fee_percent: termsNumber(stored.system),
    global_max_cap: termsNumber(stored.max_cap),
  };
  const now: FeeStructureTerms = {
    fee_percent: termsNumber(merged.system),
    global_max_cap: termsNumber(merged.max_cap),
  };
  return was.fee_percent === now.fee_percent &&
    was.global_max_cap === now.global_max_cap
    ? null
    : { before: was, after: now };
}

/**
 * What a brand save did to the brand's terms, from the stored document before
 * and after the write. Null when neither the Max cap, the member rate nor
 * the caps' currency moved, or when either document is missing. #5438: each
 * side records the currency its Max cap was typed in, so a cap is never read
 * in another currency later (a known currency on both sides that differs is
 * a change too).
 */
export function offerTermsChange(
  before: OfferTermsSource | null | undefined,
  after: OfferTermsSource | null | undefined,
): TermsChange<OfferTerms> | null {
  if (!before || !after) return null;
  const was: OfferTerms = {
    max_cap: termsNumber(before.max_cap),
    member_rate: termsNumber(before.commission_store),
    cap_currency: capCurrencyOfDoc(before),
  };
  const now: OfferTerms = {
    max_cap: termsNumber(after.max_cap),
    member_rate: termsNumber(after.commission_store),
    cap_currency: capCurrencyOfDoc(after),
  };
  const currencyMoved =
    was.cap_currency !== null &&
    now.cap_currency !== null &&
    was.cap_currency !== now.cap_currency;
  return was.max_cap === now.max_cap &&
    was.member_rate === now.member_rate &&
    !currencyMoved
    ? null
    : { before: was, after: now };
}

/** The record one save appends. Who saved is null when the save had no identity. */
export function brandTermsVersionRecord(args: {
  scope: BrandTermsScope;
  change: TermsChange<FeeStructureTerms> | TermsChange<OfferTerms>;
  effectiveFrom: Date;
  actor?: { id: string; label: string; role?: string };
  feeRateId?: string;
  offer?: { ref: unknown; source: string; offerId: number | null };
}): Record<string, unknown> {
  return {
    scope: args.scope,
    effective_from: args.effectiveFrom,
    before: args.change.before,
    after: args.change.after,
    actor_id: args.actor?.id ?? null,
    actor_label: args.actor?.label ?? null,
    actor_role: args.actor?.role ?? null,
    ...(args.feeRateId !== undefined ? { fee_rate_id: args.feeRateId } : {}),
    ...(args.offer
      ? {
          offer_ref: args.offer.ref,
          offer_source: args.offer.source,
          offer_id: args.offer.offerId,
        }
      : {}),
  };
}

/**
 * The version one brand save appends, from the stored brand document before
 * and after the write. Null when the save moved neither the Max cap nor the
 * member rate, or when the document before is missing. The admin save and the
 * brand integration save both build their record here, so the two keep the
 * same join key (`source ?? 'involve'`, `offer_id`).
 */
export function offerTermsVersionRecord(args: {
  before:
    | (OfferTermsSource & {
        _id?: unknown;
        source?: unknown;
        offer_id?: unknown;
      })
    | null
    | undefined;
  after: OfferTermsSource | null | undefined;
  effectiveFrom: Date;
  actor?: { id: string; label: string; role?: string };
}): Record<string, unknown> | null {
  const { before } = args;
  if (!before) return null;
  const change = offerTermsChange(before, args.after);
  if (!change) return null;
  return brandTermsVersionRecord({
    scope: 'offer',
    change,
    effectiveFrom: args.effectiveFrom,
    actor: args.actor,
    offer: {
      ref: before._id,
      source: String(before.source ?? 'involve'),
      offerId:
        typeof before.offer_id === 'number' && Number.isFinite(before.offer_id)
          ? before.offer_id
          : null,
    },
  });
}

/** Same reading as PAID_ONLY_WITHDRAW_FROM (common/confirmed-conversion.ts). */
const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * BRAND_TERMS_HISTORY_FROM: purchases bought at or after this instant are
 * stamped with the terms in force at their purchase time. Unset, blank, a
 * bare date or an unreadable value is off (the terms in force at ingest, as
 * before #3106's history). Set it to a time after the deploy that started
 * recording: an edit made before recording began is not in the history.
 */
export function resolveBrandTermsHistoryFrom(
  env: Record<string, string | undefined> = process.env,
): Date | null {
  const raw = (env.BRAND_TERMS_HISTORY_FROM ?? '').trim();
  if (raw === '' || !ISO_INSTANT_PATTERN.test(raw)) return null;
  const parsed = new Date(raw);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

/** The one read the stamp makes per scope; a Mongoose model fits. */
export type BrandTermsVersionReader = {
  findOne: (
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
    options: { sort: Record<string, 1 | -1> },
  ) => { lean: () => PromiseLike<unknown> };
};

/**
 * The terms in force at `purchasedAt` that a later save replaced: the
 * `before` of the FIRST version, per scope, that took effect after it. Null
 * for a scope no save touched since then (its live terms were in force).
 */
export async function loadTermsReplacedAfter(
  reader: BrandTermsVersionReader,
  args: {
    purchasedAt: Date;
    offer: { source: string; offerId: number } | null;
  },
): Promise<{
  feeStructure: FeeStructureTerms | null;
  offer: OfferTerms | null;
}> {
  const projection = { before: 1 as const, effective_from: 1 as const };
  const options = { sort: { effective_from: 1 as const, _id: 1 as const } };
  const tookEffectAfter = mongoose.trusted({ $gt: args.purchasedAt });
  const fee = (await reader
    .findOne(
      { scope: 'fee_structure', effective_from: tookEffectAfter },
      projection,
      options,
    )
    .lean()) as { before?: unknown } | null;
  const offer = args.offer
    ? ((await reader
        .findOne(
          {
            scope: 'offer',
            offer_source: args.offer.source,
            offer_id: args.offer.offerId,
            effective_from: tookEffectAfter,
          },
          projection,
          options,
        )
        .lean()) as { before?: unknown } | null)
    : null;
  return {
    feeStructure: fee ? feeStructureTermsOf(fee.before) : null,
    offer: offer ? offerTermsOf(offer.before) : null,
  };
}
