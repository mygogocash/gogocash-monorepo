import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  MintLedgerRetentionPort,
  type MintLedgerDueRow,
  type MintLedgerLiveMemberRow,
  type MintLedgerOfferCardRow,
  type MintLedgerOrderRow,
  type MintLedgerOwnMintRow,
} from './mint-ledger-retention.port';
import { AffiliateMintReservation } from './schemas/affiliate-mint-reservation.schema';

/**
 * `MintLedgerRetentionPort` on MongoDB (#6398 Part 3). The queries are the
 * ones `MintLedgerRetentionService` sent before the move. `User`, `Offer` and
 * `Conversion` are foreign collections injected here only.
 */
@Injectable()
export class MongoMintLedgerRetentionAdapter extends MintLedgerRetentionPort {
  constructor(
    @InjectModel(AffiliateMintReservation.name)
    private readonly reservations: Model<AffiliateMintReservation>,
    @InjectModel(Conversion.name)
    private readonly conversions: Model<Conversion>,
    @InjectModel(User.name)
    private readonly users: Model<User>,
    @InjectModel(Offer.name)
    private readonly offers: Model<Offer>,
  ) {
    super();
  }

  async findDueReservations(input: {
    now: Date;
    windowEnd: Date;
    limit: number;
  }): Promise<MintLedgerDueRow[]> {
    return (await this.reservations
      .find(
        {
          status: 'committed',
          expires_at: {
            $gt: input.now,
            $lte: input.windowEnd,
          },
        },
        { _id: 1, user_id: 1, offer_id: 1, created_at: 1, expires_at: 1 },
      )
      .sort({ expires_at: 1 })
      .limit(input.limit)
      .lean()) as unknown as MintLedgerDueRow[];
  }

  async findLiveMembers(
    memberIds: readonly Types.ObjectId[],
  ): Promise<MintLedgerLiveMemberRow[]> {
    return (await this.users
      .find({
        _id: { $in: memberIds },
        anonymized_at: null,
        deletion_requested_at: null,
      })
      .select({ _id: 1 })
      .lean()) as unknown as MintLedgerLiveMemberRow[];
  }

  async findInvolveOfferCards(
    offerIds: readonly number[],
  ): Promise<MintLedgerOfferCardRow[]> {
    return (await this.offers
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
      .lean()) as unknown as MintLedgerOfferCardRow[];
  }

  async findOrdersForRetention(input: {
    memberIds: readonly Types.ObjectId[];
    offerIds: readonly number[];
    excludedSources: readonly string[];
    earliestMadeAt: Date;
    orderLimit: number;
  }): Promise<MintLedgerOrderRow[]> {
    return (await this.conversions
      .find(
        {
          user_id: { $in: input.memberIds },
          offer_id: { $in: input.offerIds },
          source: { $nin: input.excludedSources },
          datetime_conversion: { $gte: input.earliestMadeAt },
        },
        {
          user_id: 1,
          offer_id: 1,
          merchant_id: 1,
          conversion_status: 1,
          datetime_conversion: 1,
          lifecycle_occurred_at: 1,
          updatedAt: 1,
        },
      )
      .sort({ datetime_conversion: -1, _id: -1 })
      .limit(input.orderLimit)
      .lean()) as unknown as MintLedgerOrderRow[];
  }

  async findOwnCommittedMints(input: {
    memberIds: readonly Types.ObjectId[];
    offerIds: readonly number[];
  }): Promise<MintLedgerOwnMintRow[]> {
    return (await this.reservations
      .find(
        {
          status: 'committed',
          user_id: { $in: input.memberIds },
          offer_id: { $in: input.offerIds },
        },
        { user_id: 1, offer_id: 1, merchant_id: 1, created_at: 1 },
      )
      .lean()) as unknown as MintLedgerOwnMintRow[];
  }

  async extendReservationExpiry(
    reservationId: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.reservations.updateOne(
      {
        _id: reservationId,
        status: 'committed',
        expires_at: { $gt: new Date() },
      },
      { $max: { expires_at: expiresAt } },
    );
  }
}

export const MINT_LEDGER_RETENTION_PORT_PROVIDER: Provider = {
  provide: MintLedgerRetentionPort,
  useClass: MongoMintLedgerRetentionAdapter,
};
