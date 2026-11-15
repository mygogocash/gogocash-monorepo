import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { StoredFloatingWidgetRow } from './floating-widget.mapping';
import {
  FloatingWidgetPort,
  type StoredFloatingWidgetSet,
} from './floating-widget.port';
import { FloatingWidgetSet } from './schemas/floating-widget-set.schema';

/**
 * `FloatingWidgetPort` on MongoDB, the `floating_widget_sets` collection
 * (#6395 Part 4). The queries are the ones `FloatingWidgetService` ran itself
 * before the move; a token's writes and reads run in its session.
 */
@Injectable()
export class MongoFloatingWidgetAdapter extends FloatingWidgetPort {
  constructor(
    @InjectModel(FloatingWidgetSet.name)
    private readonly setModel: Model<FloatingWidgetSet>,
  ) {
    super();
  }

  async findSet(
    market: string,
    tx?: TransactionToken,
  ): Promise<StoredFloatingWidgetSet | null> {
    const query = this.setModel.findOne({ key: market });
    if (tx) query.session(mongoSessionOf(tx));
    return (await query.lean().exec()) as StoredFloatingWidgetSet | null;
  }

  /** `runValidators`: the schema's rules apply to the replacing widgets too. */
  async replaceWidgets(
    market: string,
    widgets: StoredFloatingWidgetRow[],
    tx: TransactionToken,
  ): Promise<StoredFloatingWidgetSet | null> {
    return (await this.setModel
      .findOneAndUpdate(
        { key: market },
        { $set: { key: market, market, widgets } },
        {
          session: mongoSessionOf(tx),
          upsert: true,
          returnDocument: 'after',
          runValidators: true,
          setDefaultsOnInsert: true,
        },
      )
      .lean()
      .exec()) as StoredFloatingWidgetSet | null;
  }
}

/** The floating widget's port, on MongoDB, for a module's providers. */
export const FLOATING_WIDGET_PORT_PROVIDER: Provider = {
  provide: FloatingWidgetPort,
  useClass: MongoFloatingWidgetAdapter,
};
