import type { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { resolveQuarantineUserId } from 'src/involve/quarantine-evidence';

/**
 * #5185: the click-proof shop of a held row, read one way by every caller:
 * the held list and preview (`AdminMoneyOperationsService.heldShop`) and,
 * since the founder decision of 7 Nov 2026, the conversion table's reviewed
 * Release (`AdminService.releaseQuarantinedConversion`), which waits until
 * this read works.
 */

/** #5185: the hold's links for one member and shop, and its first link. */
export type HeldShop = { linkIds: Set<string>; firstLinkAt: Date | null };

/** #5185: no shop to judge (the row names no member id, or no offer). */
export const NO_SHOP: HeldShop = { linkIds: new Set(), firstLinkAt: null };

/** A member id as the users collection stores it: 24 hex, lower case. */
const MEMBER_ID = /^[0-9a-f]{24}$/;

/**
 * #5185: the member a held row names, read as its click proof reads it
 * (`user_id`, else the `aff_sub1` tag), in lower case. Null when the row
 * names none, or names something that is not a member id.
 */
export function heldMemberId(row: Record<string, unknown>): string | null {
  const id = (resolveQuarantineUserId(row) ?? '').trim().toLowerCase();
  return MEMBER_ID.test(id) ? id : null;
}

/** #5185: which shop a held row's click proof reads, and its memo key. */
type HeldShopTarget = {
  key: string;
  memberId: string;
  offerId: number;
  source: string;
  merchantId: number;
};

/**
 * #5185: the shop a held row's click proof reads for `memberId`: the order's
 * offer, its network (none reads as Involve, the schema's default) and its
 * merchant. Null when the row has no readable offer id, so there is no shop
 * to judge (`NO_SHOP`).
 */
export function heldShopTarget(
  row: Record<string, unknown>,
  memberId: string,
): HeldShopTarget | null {
  const offerId = Number(row.offer_id);
  if (!Number.isSafeInteger(offerId) || offerId <= 0) return null;
  const source =
    typeof row.source === 'string' && row.source !== ''
      ? row.source
      : 'involve';
  const merchantId = Number(row.merchant_id);
  return {
    key: `${memberId}|${offerId}|${source}|${merchantId}`,
    memberId,
    offerId,
    source,
    merchantId,
  };
}

/**
 * #5185: the member's links the hold accepts for this shop, and the hold's
 * first link, from the ingest's own rule (`issuedMintIds`,
 * `earliestIssuedMintAt`: the network's link sources, the order's offer and
 * merchant, and an Involve card's relinked identity). Rejects when either
 * read fails.
 */
export async function readHeldShop(
  ingest: Pick<
    ConversionIngestService,
    'issuedMintIds' | 'earliestIssuedMintAt'
  >,
  target: HeldShopTarget,
): Promise<HeldShop> {
  const { memberId, offerId, source, merchantId } = target;
  const [ids, firstLinkAt] = await Promise.all([
    ingest.issuedMintIds(memberId, offerId, source, merchantId),
    ingest.earliestIssuedMintAt(memberId, offerId, source, merchantId),
  ]);
  return { linkIds: new Set(ids), firstLinkAt };
}

/** An error for a log line: its message only, cut to 200 characters. */
export function logErrorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}
