import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  UntaggedOrderAlertSettingsPort,
  type StoredUntaggedOrderAlertSettings,
  type UntaggedOrderAlertSettingsWrite,
} from './untagged-order-alert-settings.port';
import {
  UntaggedOrderAlertSettings,
  UNTAGGED_ORDER_ALERT_SETTINGS_ID,
} from './schemas/untagged-order-alert-settings.schema';

/**
 * `UntaggedOrderAlertSettingsPort` on MongoDB (#6401 Part 5). The commands
 * are the ones the settings service sent before the move: `findById` of the
 * singleton, and `findByIdAndUpdate` upsert with `$set` of the three fields
 * and `$setOnInsert` of the singleton id. Both are `.lean().exec()`.
 */
@Injectable()
export class MongoUntaggedOrderAlertSettingsAdapter extends UntaggedOrderAlertSettingsPort {
  constructor(
    @InjectModel(UntaggedOrderAlertSettings.name)
    private readonly settingsModel: Model<UntaggedOrderAlertSettings>,
  ) {
    super();
  }

  async read(): Promise<StoredUntaggedOrderAlertSettings | null> {
    return (await this.settingsModel
      .findById(UNTAGGED_ORDER_ALERT_SETTINGS_ID)
      .lean()
      .exec()) as StoredUntaggedOrderAlertSettings | null;
  }

  async update(row: UntaggedOrderAlertSettingsWrite): Promise<void> {
    await this.settingsModel
      .findByIdAndUpdate(
        UNTAGGED_ORDER_ALERT_SETTINGS_ID,
        {
          $set: {
            weekly_threshold: row.weekly_threshold,
            alert_enabled: row.alert_enabled,
            updated_by: row.updated_by,
          },
          $setOnInsert: { _id: UNTAGGED_ORDER_ALERT_SETTINGS_ID },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec();
  }
}

/** The settings port, on MongoDB, for the ops-alert module. */
export const UNTAGGED_ORDER_ALERT_SETTINGS_PORT_PROVIDER: Provider = {
  provide: UntaggedOrderAlertSettingsPort,
  useClass: MongoUntaggedOrderAlertSettingsAdapter,
};
