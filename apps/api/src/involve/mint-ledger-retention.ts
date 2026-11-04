import {
  TAP_RETENTION_CONFIRMED_MS,
  TAP_RETENTION_REJECTED_MS,
  type TapOrderState,
} from 'src/tracking-tap/tap-retention';

/**
 * #3109, decision D28 (approved 25 Oct 2026): the Involve mint ledger
 * (`affiliate_mint_reservations`) keeps a committed row by the status of the
 * orders it may have led to, like the taps (tap-retention.ts), and never more
 * than 2 years after the row was made.
 *
 * Rows are not linked to orders, so an order counts for a row when it is the
 * same member, the same Involve programme (`offer_id`, or the provider ids of
 * a card Involve relinked onto it, see `relinkedOrderOfferIds`), and was placed
 * after the row was made. An order on such a provider id counts for the card
 * only when the member has no committed row of their own on that offer and
 * merchant made before the order (a day's clock skew allowed), as ingest's
 * `hasIssuedMint` matches the member's own mint first (review of #4476). While
 * any such order is Pending the row is kept 7 days at a time and read again;
 * once all are final it is kept 30 days after
 * the latest Confirmed or 90 days after the latest Rejected. A row with no order
 * keeps the deadline it has (90 days after its last write). The deadline only
 * ever moves later, and the TTL index on `expires_at` is unchanged.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** D28: never kept longer than 2 years after the row was made. */
const MINT_LEDGER_RETENTION_CAP_MS = 730 * DAY_MS;
/** While an order is Pending, the row is kept this much longer, then read again. */
const MINT_LEDGER_PENDING_RECHECK_MS = 7 * DAY_MS;
/** The daily run reads the committed rows due to expire within this window. */
export const MINT_LEDGER_RETENTION_WINDOW_MS = 3 * DAY_MS;
/** Rows one run reads at most; the rest are read the next day (`truncated`). */
export const MINT_LEDGER_RETENTION_MAX_ROWS = 10_000;

/** The switch. Only the literal `1` writes; `dry-run` counts and writes nothing. */
export const MINT_LEDGER_RETENTION_ENV = 'MINT_LEDGER_RETENTION_ENABLED';

export type MintLedgerRetentionMode = 'off' | 'dry-run' | 'apply';

/**
 * Read on every tick. Anything other than the two exact values is off, so a
 * misspelt or padded value can never write.
 */
export function mintLedgerRetentionMode(
  raw: string | undefined = process.env[MINT_LEDGER_RETENTION_ENV],
): MintLedgerRetentionMode {
  if (raw === '1') return 'apply';
  if (raw === 'dry-run') return 'dry-run';
  return 'off';
}

/** One order that may belong to a row, and when it reached its state. */
export type MintLedgerOrder = { state: TapOrderState; at: Date };

function timeOf(value: unknown): number {
  return value instanceof Date ? value.getTime() : Number.NaN;
}

/**
 * Pure: the new `expires_at` for one committed row, or `null` to leave it as
 * it is. Never earlier than the current deadline, never later than 2 years
 * after the row was made. A row or an order date it cannot read changes
 * nothing.
 */
export function nextMintLedgerExpiry(input: {
  createdAt: unknown;
  expiresAt: unknown;
  orders: readonly MintLedgerOrder[];
  now: Date;
}): Date | null {
  const created = timeOf(input.createdAt);
  const current = timeOf(input.expiresAt);
  if (!Number.isFinite(created) || !Number.isFinite(current)) return null;
  if (input.orders.length === 0) return null;
  const finals = input.orders
    .filter((order) => order.state !== 'open')
    .map(
      (order) =>
        timeOf(order.at) +
        (order.state === 'confirmed'
          ? TAP_RETENTION_CONFIRMED_MS
          : TAP_RETENTION_REJECTED_MS),
    )
    .filter((deadline) => Number.isFinite(deadline));
  const latestFinal =
    finals.length > 0 ? Math.max(...finals) : Number.NEGATIVE_INFINITY;
  const open = input.orders.some((order) => order.state === 'open');
  const wanted = open
    ? Math.max(
        input.now.getTime() + MINT_LEDGER_PENDING_RECHECK_MS,
        latestFinal,
      )
    : latestFinal;
  const next = Math.min(created + MINT_LEDGER_RETENTION_CAP_MS, wanted);
  return Number.isFinite(next) && next > current ? new Date(next) : null;
}

/** A positive safe integer, as `relinkedInvolveMintIdentity` reads ids. */
function safeId(value: unknown): number | null {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The order offer ids a card's orders may carry besides its own catalogue id,
 * once Involve has retargeted its tracking: its provider offer id and provider
 * merchant id. Mirrors `relinkedInvolveMintIdentity` in
 * conversion-ingest.service.ts, read from the card's side, with the same rule:
 * both catalogue ids must be safe positive integers, and an id counts only
 * when it differs from the catalogue offer id. Empty for a card never relinked.
 */
export function relinkedOrderOfferIds(card: {
  offer_id?: unknown;
  merchant_id?: unknown;
  provider_offer_id?: unknown;
  provider_merchant_id?: unknown;
}): number[] {
  const offerId = safeId(card.offer_id);
  if (offerId === null || safeId(card.merchant_id) === null) return [];
  const providerIds = [
    safeId(card.provider_offer_id),
    safeId(card.provider_merchant_id),
  ];
  return [...new Set(providerIds)].filter(
    (id): id is number => id !== null && id !== offerId,
  );
}
