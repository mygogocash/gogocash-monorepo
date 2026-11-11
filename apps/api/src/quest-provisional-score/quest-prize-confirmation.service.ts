import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { Quest } from 'src/point/schemas/quest.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { QuestProvisionalScoreReadService } from './quest-provisional-score.read.service';
import {
  QuestConversionScoreState,
  QuestConversionScoreStateDocument,
} from './schemas/quest-conversion-score-state.schema';

export type QuestPrizeConfirmation =
  | { confirmed: true }
  | {
      confirmed: false;
      reason:
        | 'projection_not_served'
        | 'board_not_frozen'
        | 'holder_changed'
        | 'check_unavailable';
    }
  | {
      confirmed: false;
      reason: 'orders_not_confirmed';
      unconfirmedOrders: number;
    };

@Injectable()
export class QuestPrizeConfirmationService {
  constructor(
    private readonly read: QuestProvisionalScoreReadService,
    @InjectModel(QuestConversionScoreState.name)
    private readonly stateModel: Model<QuestConversionScoreStateDocument>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {}

  /**
   * Whether a rank prize on a provisional-score quest may be paid. The board
   * counts pending orders and stops re-scoring at the grace boundary, so a
   * prize waits until every order scored for the rank holder is approved by
   * the partner today, on the frozen board only. A frozen board never
   * re-ranks, so members ranked above are not checked. An order rejected after
   * the freeze holds that rank's prize for good.
   */
  async check(
    quest: Partial<Quest> & { _id?: unknown },
    rank: number,
    holderUserId: string,
  ): Promise<QuestPrizeConfirmation> {
    if (!this.read.shouldServeProjection(quest)) {
      return { confirmed: false, reason: 'projection_not_served' };
    }
    if (quest.provisional_scoring?.state !== 'frozen') {
      return { confirmed: false, reason: 'board_not_frozen' };
    }
    const questId = new Types.ObjectId(String(quest._id));
    const projectionVersion = quest.provisional_scoring.projection_version;
    // The holder must come from the same board the payout reads it from,
    // which drops projection rows whose user no longer exists.
    const holder = (await this.read.leaderboard(quest))[rank - 1];
    if (!holder || String(holder.user_id) !== holderUserId) {
      return { confirmed: false, reason: 'holder_changed' };
    }
    const ranked = [new Types.ObjectId(holderUserId)];
    const states = (await this.stateModel
      .find(
        {
          quest_id: questId,
          projection_version: projectionVersion,
          user_id: mongoose.trusted({ $in: ranked }),
          score_active: true,
        },
        { user_id: 1, conversion_id: 1 },
      )
      .lean()) as Array<{ conversion_id: Types.ObjectId }>;
    const conversions = (await this.conversionModel
      .find(
        {
          _id: mongoose.trusted({
            $in: states.map((state) => state.conversion_id),
          }),
        },
        { conversion_status: 1 },
      )
      .lean()) as Array<{ _id: Types.ObjectId; conversion_status?: unknown }>;
    const approved = new Set(
      conversions
        .filter(
          (row) =>
            canonicalConversionStatus(row.conversion_status) === 'approved',
        )
        .map((row) => String(row._id)),
    );
    const unconfirmedOrders = states.filter(
      (state) => !approved.has(String(state.conversion_id)),
    ).length;
    return unconfirmedOrders === 0
      ? { confirmed: true }
      : { confirmed: false, reason: 'orders_not_confirmed', unconfirmedOrders };
  }
}
