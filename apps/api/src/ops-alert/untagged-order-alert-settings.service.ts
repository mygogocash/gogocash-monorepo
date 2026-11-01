import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  isUntaggedOrderAlertEnabled,
  resolveUntaggedOrderWeeklyThreshold,
} from './untagged-orders';
import {
  UntaggedOrderAlertSettings,
  UNTAGGED_ORDER_ALERT_SETTINGS_ID,
} from './schemas/untagged-order-alert-settings.schema';

const MIN_THRESHOLD = 1;
const MAX_THRESHOLD = 1000;

export type UntaggedAlertSettingsSource = 'stored' | 'env_fallback';

export type UntaggedAlertSettingsView = {
  weekly_threshold: number;
  alert_enabled: boolean;
  source: UntaggedAlertSettingsSource;
};

export type UntaggedAlertSettingsPatch = {
  weekly_threshold?: number;
  alert_enabled?: boolean;
};

/**
 * #4955 — read/write the untagged alert level and on/off flag.
 * Stored Mongo wins; otherwise env; otherwise defaults (5 / off).
 */
@Injectable()
export class UntaggedOrderAlertSettingsService {
  private readonly logger = new Logger(UntaggedOrderAlertSettingsService.name);

  constructor(
    @InjectModel(UntaggedOrderAlertSettings.name)
    private readonly settingsModel: Model<UntaggedOrderAlertSettings>,
  ) {}

  async read(): Promise<UntaggedAlertSettingsView> {
    const stored = await this.settingsModel
      .findById(UNTAGGED_ORDER_ALERT_SETTINGS_ID)
      .lean()
      .exec();
    if (stored && Number.isFinite(stored.weekly_threshold)) {
      return {
        weekly_threshold: clampThreshold(Number(stored.weekly_threshold)),
        alert_enabled: stored.alert_enabled === true,
        source: 'stored',
      };
    }
    const { threshold, fallback } = resolveUntaggedOrderWeeklyThreshold();
    if (fallback) {
      this.logger.warn(
        'untagged_orders_misconfigured setting=UNTAGGED_ORDER_WEEKLY_THRESHOLD using_default',
      );
    }
    return {
      weekly_threshold: threshold,
      alert_enabled: isUntaggedOrderAlertEnabled(),
      source: 'env_fallback',
    };
  }

  async update(
    patch: UntaggedAlertSettingsPatch,
    actorId: string,
  ): Promise<UntaggedAlertSettingsView> {
    if (
      patch.weekly_threshold === undefined &&
      patch.alert_enabled === undefined
    ) {
      throw new BadRequestException(
        'Send weekly_threshold and/or alert_enabled.',
      );
    }
    const current = await this.read();
    const weekly_threshold =
      patch.weekly_threshold !== undefined
        ? assertThreshold(patch.weekly_threshold)
        : current.weekly_threshold;
    const alert_enabled =
      patch.alert_enabled !== undefined
        ? patch.alert_enabled === true
        : current.alert_enabled;

    await this.settingsModel
      .findByIdAndUpdate(
        UNTAGGED_ORDER_ALERT_SETTINGS_ID,
        {
          $set: {
            weekly_threshold,
            alert_enabled,
            updated_by: actorId,
          },
          $setOnInsert: { _id: UNTAGGED_ORDER_ALERT_SETTINGS_ID },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .exec();

    return {
      weekly_threshold,
      alert_enabled,
      source: 'stored',
    };
  }
}

function assertThreshold(value: number): number {
  if (
    !Number.isSafeInteger(value) ||
    value < MIN_THRESHOLD ||
    value > MAX_THRESHOLD
  ) {
    throw new BadRequestException(
      `weekly_threshold must be a whole number from ${MIN_THRESHOLD} to ${MAX_THRESHOLD}.`,
    );
  }
  return value;
}

function clampThreshold(value: number): number {
  if (!Number.isSafeInteger(value)) return 5;
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, value));
}
