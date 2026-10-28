import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { tapOrderStateForStatus } from 'src/tracking-tap/tap-retention';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MINT_LEDGER_RETENTION_MAX_ROWS,
  MINT_LEDGER_RETENTION_WINDOW_MS,
  nextMintLedgerExpiry,
  relinkedOrderOfferIds,
  type MintLedgerOrder,
} from './mint-ledger-retention';
import { AffiliateMintReservation } from './schemas/affiliate-mint-reservation.schema';

/** Rows read per batch of member and order lookups. */
const BATCH_SIZE = 500;
/** Orders read per batch; reaching it sets `truncated`. */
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

type DueRow = {
  _id: string;
  user_id: Types.ObjectId;
  offer_id: number;
  created_at: unknown;
  expires_at: unknown;
};

type OrderRow = {
  user_id?: unknown;
  offer_id?: unknown;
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

function uniqueMembers(rows: readonly DueRow[]): Types.ObjectId[] {
  return [
    ...new Map(rows.map((row) => [String(row.user_id), row.user_id])).values(),
  ];
}

/**
 * #3109 (D28): once a day, keep the committed mint-ledger rows that are due
 * to expire while their member's orders on that programme still need them
 * (rules in mint-ledger-retention.ts). Reads at most `maxRows` rows, earliest
 * deadline first. Writes only `$max` on `expires_at`, so it never shortens a
 * deadline and never undoes a newer write. Members who are erased or waiting
 * for deletion are skipped. Returns counts only.
 */
@Injectable()
export class MintLedgerRetentionService {
  constructor(
    @InjectModel(AffiliateMintReservation.name)
    private readonly reservations: Model<AffiliateMintReservation>,
    @InjectModel(Conversion.name)
    private readonly conversions: Model<Conversion>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    @InjectModel(Offer.name)
    private readonly offers: Model<Offer>,
  ) {}

  async sweep(options: {
    apply: boolean;
    now?: Date;
    maxRows?: number;
  }): Promise<MintLedgerRetentionResult> {
    const now = options.now ?? new Date();
    const maxRows = options.maxRows ?? MINT_LEDGER_RETENTION_MAX_ROWS;
    const due = (await this.reservations
      .find(
        {
          status: 'committed',
          expires_at: {
            $gt: now,
            $lte: new Date(now.getTime() + MINT_LEDGER_RETENTION_WINDOW_MS),
          },
        },
        { _id: 1, user_id: 1, offer_id: 1, created_at: 1, expires_at: 1 },
      )
      .sort({ expires_at: 1 })
      .limit(maxRows + 1)
      .lean()) as unknown as DueRow[];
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
    rows: DueRow[],
    apply: boolean,
    now: Date,
    result: MintLedgerRetentionResult,
  ): Promise<void> {
    // An erased member, or one waiting for deletion, is never kept longer:
    // their rows expire on the deadline they already have.
    const liveMembers = (await this.users
      .find({
        _id: { $in: uniqueMembers(rows) },
        anonymized_at: null,
        deletion_requested_at: null,
      })
      .select({ _id: 1 })
      .lean()) as unknown as Array<{ _id: unknown }>;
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
    const cards = (await this.offers
      .find({
        source: { $in: ['involve', null] },
        offer_id: { $in: offerIds },
      })
      .select({
        offer_id: 1,
        merchant_id: 1,
        provider_offer_id: 1,
        provider_merchant_id: 1,
      })
      .lean()) as unknown as CardRow[];
    // An order placed on a card that Involve relinked carries its provider ids.
    const relinked = new Map<number, Set<number>>();
    for (const card of cards) {
      const ids = relinked.get(Number(card.offer_id)) ?? new Set<number>();
      for (const id of relinkedOrderOfferIds(card)) ids.add(id);
      relinked.set(Number(card.offer_id), ids);
    }
    const orderOfferIds = new Set<number>(offerIds);
    for (const ids of relinked.values()) {
      for (const id of ids) orderOfferIds.add(id);
    }
    const orders = (await this.conversions
      .find(
        {
          user_id: { $in: uniqueMembers(kept) },
          offer_id: { $in: [...orderOfferIds] },
          source: { $nin: OTHER_NETWORKS },
          datetime_conversion: {
            $gte: new Date(Math.min(...madeTimes) - CLOCK_SKEW_MS),
          },
        },
        {
          user_id: 1,
          offer_id: 1,
          conversion_status: 1,
          datetime_conversion: 1,
          lifecycle_occurred_at: 1,
          updatedAt: 1,
        },
      )
      .limit(ORDERS_PER_BATCH)
      .lean()) as unknown as OrderRow[];
    if (orders.length >= ORDERS_PER_BATCH) result.truncated = true;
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
        // Checked against the clock at write time, not the run's `now`: a row
        // can expire while the run is still reading, and must not be revived.
        await this.reservations.updateOne(
          {
            _id: row._id,
            status: 'committed',
            expires_at: { $gt: new Date() },
          },
          { $max: { expires_at: next } },
        );
      }
      result.extended += 1;
    }
  }
}
