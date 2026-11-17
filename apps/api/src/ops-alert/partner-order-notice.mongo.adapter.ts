import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { POSTBACK_AWAITS_PULL_NOTICE_REASON } from './partner-order-notice';
import {
  PartnerOrderNoticePort,
  type PartnerNoticeAwaitingPullGroup,
  type PartnerNoticeInsert,
  type PartnerNoticeOutcomeCount,
} from './partner-order-notice.port';
import { PartnerOrderNotice } from './schemas/partner-order-notice.schema';

/**
 * `PartnerOrderNoticePort` on MongoDB (#6401 Part 4). The commands are the
 * ones `PartnerOrderNoticeService` sent before the move: `create` of the
 * notice, `findOne` of the partner sorted newest-first with `received_at`
 * only, and the two aggregates. Awaited without `.exec()`. A store error is
 * rethrown; the service is what catches a failed insert.
 */
@Injectable()
export class MongoPartnerOrderNoticeAdapter extends PartnerOrderNoticePort {
  constructor(
    @InjectModel(PartnerOrderNotice.name)
    private readonly noticeModel: Model<PartnerOrderNotice>,
  ) {
    super();
  }

  async insert(row: PartnerNoticeInsert): Promise<void> {
    await this.noticeModel.create(row);
  }

  async latestReceivedAt(partner: string): Promise<Date | null> {
    const latest = await this.noticeModel
      .findOne({ partner })
      .sort({ received_at: -1 })
      .select({ received_at: 1 })
      .lean<{ received_at?: Date } | null>();
    return latest?.received_at instanceof Date ? latest.received_at : null;
  }

  async outcomeCounts(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeOutcomeCount[]> {
    return this.noticeModel.aggregate<PartnerNoticeOutcomeCount>([
      { $match: { partner, received_at: { $gte: from, $lt: to } } },
      { $group: { _id: '$outcome', count: { $sum: 1 } } },
    ]);
  }

  async awaitingPullGroups(
    partner: string,
    from: Date,
    to: Date,
  ): Promise<PartnerNoticeAwaitingPullGroup[]> {
    return this.noticeModel.aggregate<PartnerNoticeAwaitingPullGroup>([
      {
        $match: {
          partner,
          received_at: { $gte: from, $lt: to },
          outcome: 'dropped',
          reason: POSTBACK_AWAITS_PULL_NOTICE_REASON,
        },
      },
      {
        $group: {
          _id: '$conversion_id',
          count: { $sum: 1 },
          latest_at: { $max: '$received_at' },
        },
      },
    ]);
  }
}

/** The partner-order-notice port, on MongoDB, for the ops-alert module. */
export const PARTNER_ORDER_NOTICE_PORT_PROVIDER: Provider = {
  provide: PartnerOrderNoticePort,
  useClass: MongoPartnerOrderNoticeAdapter,
};
