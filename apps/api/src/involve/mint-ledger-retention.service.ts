import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import { tapOrderStateForStatus } from 'src/tracking-tap/tap-retention';

import {
  MINT_LEDGER_RETENTION_MAX_ROWS,
  MINT_LEDGER_RETENTION_WINDOW_MS,
  nextMintLedgerExpiry,
  relinkedOrderOfferIds,
  type MintLedgerOrder,
} from './mint-ledger-retention';
import {
  MintLedgerRetentionPort,
  type MintLedgerDueRow,
} from './mint-ledger-retention.port';

/** Rows read per batch of member and order lookups. */
const BATCH_SIZE = 500;
/**
 * Orders read per batch, newest first; reaching it sets `truncated`. Orders
 * older than the cut are not counted. A row whose deciding order is older than
 * the cut is kept for less time than D28 asks, or left to expire as before.
 */
const ORDERS_PER_BATCH = 20_000;
/** An order may be stamped up to a day before the row (partner clocks). */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
/** Orders from these networks never come from an Involve link. */
const OTHER_NETWORKS = ['optimise', 'accesstrade', 'impact'];

export type MintLedgerRetentionResult = {
  due: number;
  extended: number;
  unchanged: number;
  skipped_member: number;
  truncated: boolean;
};

type OrderRow = {
  user_id?: unknown;
  offer_id?: unknown;
  merchant_id?: unknown;
  conversion_status?: unknown;
  datetime_conversion?: unknown;
  lifecycle_occurred_at?: unknown;
  updatedAt?: unknown;
};

type CardRow = {
  offer_id?: unknown;
  merchant_id?: unknown;
  provider_offer_id?: unknown;
  provider_merchant_id?: unknown;
};

function dateOf(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value
    : null;
}

function uniqueMembers(rows: readonly MintLedgerDueRow[]): Types.ObjectId[] {
  return [
    ...new Map(rows.map((row) => [String(row.user_id), row.user_id])).values(),
  ];
}

/**
 * A mint's member, offer and merchant: the tuple ingest's `hasIssuedMint`
 * matches. Null when the merchant id cannot be read, as `hasIssuedMint` then
 * finds no mint at all.
 */
function mintKey(
  userId: unknown,
  offerId: unknown,
  merchantId: unknown,
): string | null {
  const merchant = Number(merchantId);
  return Number.isSafeInteger(merchant) && merchant > 0
    ? `${String(userId)}:${String(offerId)}:${merchant}`
    : null;
}

/**
 * #3109 (D28): once a day, keep the committed mint-ledger rows that are due
 * to expire while their member's orders on that programme still need them
 * (rules in mint-ledger-retention.ts). Reads at most `maxRows` rows, earliest
 * deadline first, and at most 20,000 orders per 500 rows, newest first.
 * Writes only `$max` on `expires_at`, so it never shortens a deadline and
 * never undoes a newer write. Members who are erased or waiting for deletion
 * are skipped. Returns counts only.
 */
@Injectable()
export class MintLedgerRetentionService {
  constructor(private readonly store: MintLedgerRetentionPort) {}

  async sweep(options: {
    apply: boolean;
    now?: Date;
    maxRows?: number;
  }): Promise<MintLedgerRetentionResult> {
    const now = options.now ?? new Date();
    const maxRows = options.maxRows ?? MINT_LEDGER_RETENTION_MAX_ROWS;
    const windowEnd = new Date(now.getTime() + MINT_LEDGER_RETENTION_WINDOW_MS);
    const due = await this.store.findDueReservations({
      now,
      windowEnd,
      limit: maxRows + 1,
    });
    const rows = due.slice(0, maxRows);
    const result: MintLedgerRetentionResult = {
      due: rows.length,
      extended: 0,
      unchanged: 0,
      skipped_member: 0,
      truncated: due.length > maxRows,
    };
    for (let start = 0; start < rows.length; start += BATCH_SIZE) {
      await this.sweepBatch(
        rows.slice(start, start + BATCH_SIZE),
        options.apply,
        now,
        result,
      );
    }
    return result;
  }

  private async sweepBatch(
    rows: MintLedgerDueRow[],
    apply: boolean,
    now: Date,
    result: MintLedgerRetentionResult,
  ): Promise<void> {
    const liveMembers = await this.store.findLiveMembers(uniqueMembers(rows));
    const live = new Set(liveMembers.map((member) => String(member._id)));
    const kept = rows.filter((row) => live.has(String(row.user_id)));
    result.skipped_member += rows.length - kept.length;
    const madeTimes = kept
      .map((row) => dateOf(row.created_at)?.getTime())
      .filter((time): time is number => time !== undefined);
    if (madeTimes.length === 0) {
      result.unchanged += kept.length;
      return;
    }
    const offerIds = [...new Set(kept.map((row) => row.offer_id))];
    const cards = (await this.store.findInvolveOfferCards(
      offerIds,
    )) as unknown as CardRow[];
    const relinked = new Map<number, Set<number>>();
    for (const card of cards) {
      const ids = relinked.get(Number(card.offer_id)) ?? new Set<number>();
      for (const id of relinkedOrderOfferIds(card)) ids.add(id);
      relinked.set(Number(card.offer_id), ids);
    }
    const orderOfferIds = new Set<number>(offerIds);
    const relinkedIds = new Set<number>();
    for (const ids of relinked.values()) {
      for (const id of ids) {
        orderOfferIds.add(id);
        relinkedIds.add(id);
      }
    }
    const orders = (await this.store.findOrdersForRetention({
      memberIds: uniqueMembers(kept),
      offerIds: [...orderOfferIds],
      excludedSources: OTHER_NETWORKS,
      earliestMadeAt: new Date(Math.min(...madeTimes) - CLOCK_SKEW_MS),
      orderLimit: ORDERS_PER_BATCH,
    })) as unknown as OrderRow[];
    if (orders.length >= ORDERS_PER_BATCH) result.truncated = true;
    const ownMints = await this.ownMintKeys(kept, orders, relinkedIds);
    for (const row of kept) {
      const made = dateOf(row.created_at);
      const accepted = new Set<unknown>([
        row.offer_id,
        ...(relinked.get(row.offer_id) ?? []),
      ]);
      const mine: MintLedgerOrder[] = [];
      for (const order of orders) {
        const placed = dateOf(order.datetime_conversion);
        if (
          !made ||
          !placed ||
          String(order.user_id) !== String(row.user_id) ||
          !accepted.has(order.offer_id) ||
          placed.getTime() < made.getTime() - CLOCK_SKEW_MS
        ) {
          continue;
        }
        if (order.offer_id !== row.offer_id) {
          const key = mintKey(order.user_id, order.offer_id, order.merchant_id);
          const ownMade = key === null ? undefined : ownMints.get(key);
          if (
            ownMade !== undefined &&
            placed.getTime() >= ownMade - CLOCK_SKEW_MS
          ) {
            continue;
          }
        }
        mine.push({
          state: tapOrderStateForStatus(order.conversion_status),
          at:
            dateOf(order.lifecycle_occurred_at) ??
            dateOf(order.updatedAt) ??
            placed,
        });
      }
      const next = nextMintLedgerExpiry({
        createdAt: row.created_at,
        expiresAt: row.expires_at,
        orders: mine,
        now,
      });
      if (!next) {
        result.unchanged += 1;
        continue;
      }
      if (apply) {
        await this.store.extendReservationExpiry(row._id, next);
      }
      result.extended += 1;
    }
  }

  private async ownMintKeys(
    kept: readonly MintLedgerDueRow[],
    orders: readonly OrderRow[],
    relinkedIds: ReadonlySet<number>,
  ): Promise<Map<string, number>> {
    if (!orders.some((order) => relinkedIds.has(order.offer_id as number))) {
      return new Map();
    }
    const own = await this.store.findOwnCommittedMints({
      memberIds: uniqueMembers(kept),
      offerIds: [...relinkedIds],
    });
    const madeAt = new Map<string, number>();
    for (const mint of own) {
      const key = mintKey(mint.user_id, mint.offer_id, mint.merchant_id);
      const made = dateOf(mint.created_at)?.getTime();
      if (key === null || made === undefined) continue;
      madeAt.set(key, Math.min(madeAt.get(key) ?? made, made));
    }
    return madeAt;
  }
}
