import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { TapClientPlatform } from 'src/tracking-tap/tap-client';
import {
  TestOrderLog,
  type TestOrderLogResult,
} from './schemas/test-order-log.schema';

export interface RecordTestOrderInput {
  readonly client_platform: TapClientPlatform;
  readonly client_version?: string;
  readonly offer_id: number;
  readonly partner: string;
  readonly result: TestOrderLogResult;
  readonly shop?: string;
  /** MASKED admin ref only. */
  readonly actor_ref?: string;
  readonly reason?: string;
  readonly occurred_at?: Date;
}

/**
 * #3133 B4 — writer for the admin test-order log.
 *
 * Call sites (release smoke, Monday cron) land later; this is the durable
 * hook so those runners have one place to record phone, app version, shop
 * and result without inventing a second collection.
 */
@Injectable()
export class TestOrderLogService {
  private readonly logger = new Logger(TestOrderLogService.name);

  constructor(
    @InjectModel(TestOrderLog.name)
    private readonly logModel: Model<TestOrderLog>,
  ) {}

  async record(input: RecordTestOrderInput): Promise<void> {
    const offerId = Number(input.offer_id);
    if (!Number.isSafeInteger(offerId) || offerId <= 0) {
      this.logger.warn('test_order_log_skipped reason=invalid_offer_id');
      return;
    }
    try {
      await this.logModel.create({
        occurred_at: input.occurred_at ?? new Date(),
        client_platform: input.client_platform,
        ...(input.client_version
          ? { client_version: input.client_version.trim().slice(0, 32) }
          : {}),
        offer_id: offerId,
        partner: input.partner.trim().toLowerCase() || 'involve',
        result: input.result,
        ...(input.shop ? { shop: input.shop.trim().slice(0, 120) } : {}),
        ...(input.actor_ref
          ? { actor_ref: input.actor_ref.trim().slice(0, 16) }
          : {}),
        ...(input.reason ? { reason: input.reason.trim().slice(0, 120) } : {}),
      });
    } catch (error) {
      this.logger.error(
        `test_order_log_write_failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }
}
