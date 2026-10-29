import { networkConversionId } from 'src/affiliate/network-conversion-id';

/**
 * #3111: pure mapping for Impact orders ("actions") read from the Partner API
 * (GET /Mediapartners/{AccountSID}/Actions, Partner API reference v16), kept
 * apart from HTTP and Mongo so the part most likely to drift from the live
 * shape is tested on its own.
 *
 * - `Id` is Impact's action id: the order's `provider_conversion_id`. The
 *   stored `conversion_id` is derived from it (the #3110 range).
 * - `CampaignId` is the Impact programme id, which the Impact seed stores as
 *   both `offer_id` and `merchant_id`, so the mint receipt check matches it.
 * - `SubId1` is the member tag the Impact mint puts on every link.
 * - `State` is PENDING, APPROVED (locked in to pay us) or REVERSED.
 * - `Currency` is required: an action without one is not mapped, so it is
 *   never priced as USD (#3111 review).
 * - `raw` keeps only the order fields listed below, never the customer's
 *   city, region, area or country.
 */

type ImpactAction = Record<string, unknown>;

const IMPACT_RAW_FIELDS = [
  'Id',
  'CampaignId',
  'CampaignName',
  'ActionTrackerId',
  'ActionTrackerName',
  'State',
  'AdId',
  'Payout',
  'Amount',
  'Currency',
  'IntendedPayout',
  'IntendedAmount',
  'DeltaPayout',
  'DeltaAmount',
  'EventDate',
  'CreationDate',
  'LockingDate',
  'ClearedDate',
  'ReferringDate',
  'ReferringType',
  'Oid',
  'SubId1',
] as const;

function asString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** Impact action state to conversion status. Anything else waits as pending. */
function conversionStatusOf(
  state: unknown,
): 'pending' | 'approved' | 'rejected' {
  switch (asString(state)?.toUpperCase()) {
    case 'APPROVED':
      return 'approved';
    case 'REVERSED':
      return 'rejected';
    default:
      return 'pending';
  }
}

/** The action's ISO 4217 currency in upper case, or undefined when Impact sent none. */
export function impactActionCurrency(raw: ImpactAction): string | undefined {
  return asString(raw.Currency)?.toUpperCase();
}

function keptRaw(raw: ImpactAction): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const field of IMPACT_RAW_FIELDS) {
    if (raw[field] !== undefined) kept[field] = raw[field];
  }
  return { ...kept, source: 'impact_pull' };
}

export function mapImpactActionToConversionPayload(
  raw: ImpactAction,
): Record<string, unknown> | null {
  const providerConversionId = asString(raw.Id);
  if (!providerConversionId) return null;
  const currency = impactActionCurrency(raw);
  if (!currency) return null;

  // A row without a programme id is still stored, and held by the receipt
  // check (offer 0 never matches a mint), so ops can see it.
  const campaignId = asFiniteNumber(raw.CampaignId) ?? 0;

  const rawUid = asString(raw.SubId1);
  const affSub1 = rawUid
    ? rawUid.startsWith('user_id:')
      ? rawUid
      : `user_id:${rawUid}`
    : undefined;

  const rawDate = asString(raw.EventDate) ?? asString(raw.CreationDate);
  const eventDate = rawDate ? new Date(rawDate) : new Date();

  return {
    conversion_id: networkConversionId('impact', providerConversionId),
    provider_conversion_id: providerConversionId,
    source: 'impact',
    offer_id: campaignId,
    offer_name: asString(raw.CampaignName) ?? `Impact Offer ${campaignId}`,
    merchant_id: campaignId,
    aff_sub1: affSub1,
    conversion_status: conversionStatusOf(raw.State),
    datetime_conversion: Number.isNaN(eventDate.getTime())
      ? new Date()
      : eventDate,
    currency,
    sale_amount: asFiniteNumber(raw.Amount) ?? 0,
    payout: asFiniteNumber(raw.Payout) ?? 0,
    raw: keptRaw(raw),
  };
}

/**
 * A member tag as our Impact links set it: the 24-hex user id, with or without
 * the `user_id:` prefix that the shared mapper adds.
 */
const IMPACT_NOTICE_MEMBER_TAG = /^(?:user_id:)?[0-9a-fA-F]{24}$/;

/**
 * #3111 slice 2: an Impact order notice, from the Event Notification URL set
 * in the Impact portal. The URL template sends the Actions field names (Id,
 * CampaignId, State, Payout, Amount, Currency, EventDate, SubId1), so a notice
 * maps through `mapImpactActionToConversionPayload`, with four rules of its
 * own:
 * - D36 (founder, 25 Oct 2026): only the nightly re-read, our authenticated
 *   pull, approves. An APPROVED notice is stored as pending and the partner's
 *   word stays in `raw.State`. A REVERSED notice still rejects, as any
 *   partner's notice may; only the nightly re-read (while it is on, for orders
 *   Impact updated in the last four months) or an operator can move it back.
 * - A notice without a readable EventDate or CreationDate is not stored: the
 *   first write fixes `datetime_conversion` for good, so a guessed date would
 *   outlive the real one the pull reads.
 * - A notice is stored only with a positive programme id and a member tag in
 *   the form our links set, because the first write fixes `offer_id` and
 *   `aff_sub1` for good, so a malformed macro would stop the order from ever
 *   being approved. The nightly pull still stores such rows.
 * - `raw.source` reads `impact_notice`, so a row a notice wrote is told apart
 *   from one the pull wrote.
 */
export function mapImpactNoticeToConversionPayload(
  notice: ImpactAction,
): Record<string, unknown> | null {
  const rawDate = asString(notice.EventDate) ?? asString(notice.CreationDate);
  if (!rawDate || Number.isNaN(new Date(rawDate).getTime())) return null;
  const campaignId = asFiniteNumber(notice.CampaignId);
  if (!Number.isSafeInteger(campaignId) || campaignId <= 0) return null;
  const memberTag = asString(notice.SubId1);
  if (!memberTag || !IMPACT_NOTICE_MEMBER_TAG.test(memberTag)) return null;
  const mapped = mapImpactActionToConversionPayload(notice);
  if (!mapped) return null;
  const raw =
    mapped.raw && typeof mapped.raw === 'object'
      ? (mapped.raw as Record<string, unknown>)
      : {};
  return {
    ...mapped,
    conversion_status:
      mapped.conversion_status === 'approved'
        ? 'pending'
        : mapped.conversion_status,
    raw: { ...raw, source: 'impact_notice' },
  };
}
