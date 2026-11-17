import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { TrackingTap } from './schemas/tracking-tap.schema';
import { TrackingTapDropCountPort } from './tracking-tap-drop-count.port';
import {
  TRACKING_TAP_DROP_COUNTS_COLLECTION,
  type TrackingTapDropCountDocument,
} from './tracking-tap-drop-count';

/**
 * `TrackingTapDropCountPort` on MongoDB, the `tracking_tap_drop_counts`
 * collection (#6398 Part 1). The collection has no Mongoose model: it is the
 * raw driver collection of the tap model's connection, as
 * `TrackingTapService` reached it before the move, with the same filter,
 * update and options. The clock is never read here: the stamp comes in as an
 * argument.
 */
@Injectable()
export class MongoTrackingTapDropCountAdapter extends TrackingTapDropCountPort {
  constructor(
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
  ) {
    super();
  }

  async addToDay(day: string, count: number, at: Date): Promise<void> {
    await this.tapModel.db
      .collection<TrackingTapDropCountDocument>(
        TRACKING_TAP_DROP_COUNTS_COLLECTION,
      )
      .updateOne(
        { _id: day },
        { $inc: { count }, $set: { updated_at: at } },
        { upsert: true },
      );
  }
}

export const TRACKING_TAP_DROP_COUNT_PORT_PROVIDER: Provider = {
  provide: TrackingTapDropCountPort,
  useClass: MongoTrackingTapDropCountAdapter,
};
