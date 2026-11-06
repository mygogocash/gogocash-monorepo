import { ConflictException } from '@nestjs/common';
import type { ClientSession } from 'mongoose';

import {
  ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE,
  ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_MESSAGE,
  adminV2PartnerCurrencyHeldOf,
  adminV2ProgramCapCurrency,
  type AdminV2MaxCapCurrency,
  type AdminV2PartnerCurrencyHeld,
} from '@gogocash/contracts';
import {
  type CapCurrencyGuardMode,
  PARTNER_CURRENCY_HELD_FIELD,
} from 'src/affiliate/cap-currency-guard';

import type { AppendActivityInput } from './activity/admin-activity.service';
import {
  brandIdOf,
  programmeDisplayName,
} from './activity/offer-programme-activity';

/**
 * #5438 slice 3 (founder decision C, 4 Nov 2026): the one-step accept of a
 * partner currency a partner sync kept a capped program out of
 * (`PATCH /admin/offer/:id/partner-currency`, AdminService
 * `acceptOfferPartnerCurrency`). The decision is that an admin accepts the
 * change by re-entering the caps in the new currency. Before this, that
 * meant clearing both caps and waiting for a sync, which left the program
 * capped only by the Fee Structure Max cap meanwhile. Here the currency and
 * the caps typed again are saved in one write, so the program is never
 * without its caps.
 */

/** On the error filter's allowlist (FEATURE_ERROR_CODES). */
const PARTNER_CURRENCY_NOT_HELD =
  'PARTNER_CURRENCY_NOT_HELD' satisfies typeof ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_CODE;

/** The 409 when the program no longer holds the currency the page sent. */
export function partnerCurrencyNotHeld(
  message: string = ADMIN_V2_PARTNER_CURRENCY_NOT_HELD_MESSAGE,
): ConflictException {
  return new ConflictException({ code: PARTNER_CURRENCY_NOT_HELD, message });
}

/**
 * Review round 1, M1: the program as the admin read (`GET
 * /offer/admin/:id`) sends it. The held partner currency is sent only while
 * the guard is `1` and the record still describes the program
 * (`adminV2PartnerCurrencyHeldOf`), the rule the accept route applies, so
 * the page never offers an accept the route refuses. Off and in dry-run no
 * sync keeps a currency, so a record left from an earlier `1` is dropped.
 */
export function withHeldPartnerCurrencyShown<T extends object>(
  offer: T,
  mode: CapCurrencyGuardMode,
): T {
  const record = offer as Record<string, unknown>;
  if (!(PARTNER_CURRENCY_HELD_FIELD in record)) return offer;
  if (mode === 'on' && adminV2PartnerCurrencyHeldOf(record) !== null) {
    return offer;
  }
  const { [PARTNER_CURRENCY_HELD_FIELD]: _hidden, ...shown } = record;
  return shown as T;
}

type AcceptWriter = {
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>,
  ): { lean(): { exec(): Promise<unknown> } };
};

/**
 * The write: the held currency and the caps sent, with the record cleared,
 * only while the program still has the currency and the record the check
 * read. A sync that recorded another partner currency, or saved one, in the
 * meantime makes the filter miss, and nothing is saved (409).
 */
export async function writePartnerCurrencyAccept(
  offers: AcceptWriter,
  input: {
    programId: unknown;
    /** The program's `currency` as the check read it. */
    storedCurrency: unknown;
    /**
     * Review round 1, L5: both caps as the check read them, so a cap saved
     * in between (one nobody typed again) makes the write miss.
     */
    storedCaps: { max_cap: unknown; upsize_max_cap: unknown };
    held: AdminV2PartnerCurrencyHeld;
    write: {
      currency: string;
      cap_currency: AdminV2MaxCapCurrency;
      max_cap?: number | null;
      upsize_max_cap?: number | null;
    };
  },
  session?: ClientSession,
): Promise<Record<string, unknown>> {
  const { currency, ...caps } = input.write;
  const updated = (await offers
    .findOneAndUpdate(
      {
        _id: input.programId,
        currency:
          input.storedCurrency === undefined ? null : input.storedCurrency,
        max_cap: storedOrNull(input.storedCaps.max_cap),
        upsize_max_cap: storedOrNull(input.storedCaps.upsize_max_cap),
        [`${PARTNER_CURRENCY_HELD_FIELD}.currency`]: input.held.currency,
        [`${PARTNER_CURRENCY_HELD_FIELD}.kept`]: input.held.kept,
      },
      {
        $set: { currency, ...caps },
        $unset: { [PARTNER_CURRENCY_HELD_FIELD]: 1 },
      },
      { returnDocument: 'after', ...(session ? { session } : {}) },
    )
    .lean()
    .exec()) as Record<string, unknown> | null;
  if (!updated) throw partnerCurrencyNotHeld();
  return updated;
}

/** A Mongo filter value: a missing field reads as null. */
function storedOrNull(value: unknown): unknown {
  return value === undefined ? null : value;
}

function capOrNull(value: unknown): unknown {
  return value === undefined ? null : value;
}

function shownCode(code: string): string {
  return code || 'no currency';
}

/**
 * The change-history entry of an accept (`offer.partner_currency.accepted`),
 * in the brand's history: the two currencies, the caps before and after, and
 * the market metadata the caller adds.
 */
export function partnerCurrencyAcceptedEntry(input: {
  offerId: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  held: AdminV2PartnerCurrencyHeld;
  actor: { id: string; label: string };
  geo: Record<string, unknown>;
  now: Date;
}): AppendActivityInput {
  const capCurrencyBefore = adminV2ProgramCapCurrency(input.before);
  const capCurrencyAfter = adminV2ProgramCapCurrency(input.after);
  const brandId = brandIdOf(input.before) ?? brandIdOf(input.after);
  return {
    actor_type: 'admin',
    actor_id: input.actor.id,
    actor_label: input.actor.label,
    action: 'offer.partner_currency.accepted',
    entity_type: 'offer',
    entity_id: input.offerId,
    summary: `Accepted ${shownCode(input.held.currency)} for ${programmeDisplayName(
      input.after,
    )}: the caps were typed again in ${capCurrencyAfter} (they were in ${capCurrencyBefore})`,
    occurred_at: input.now,
    metadata: {
      ...input.geo,
      currency_kept: input.held.kept,
      partner_currency: input.held.currency,
      cap_currency_before: capCurrencyBefore,
      cap_currency_after: capCurrencyAfter,
      max_cap_before: capOrNull(input.before.max_cap),
      max_cap_after: capOrNull(input.after.max_cap),
      upsize_max_cap_before: capOrNull(input.before.upsize_max_cap),
      upsize_max_cap_after: capOrNull(input.after.upsize_max_cap),
      ...(brandId ? { brand_id: brandId, subject_ids: [brandId] } : {}),
    },
  };
}
