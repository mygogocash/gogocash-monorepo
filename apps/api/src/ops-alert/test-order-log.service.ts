import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  TestOrderLog,
  type TestOrderPlatform,
  type TestOrderResult,
} from './schemas/test-order-log.schema';

export interface RecordTestOrderInput {
  readonly platform: TestOrderPlatform;
  readonly appVersion: string;
  readonly shop: string;
  readonly result: TestOrderResult;
  readonly runner: string;
  readonly offerId?: number;
  readonly note?: string;
  readonly occurredAt?: Date;
}

/**
 * #3133 B4 hook — append-only writes for release / Monday test orders.
 * No admin UI yet; this is the storage contract a later page will use.
 */
@Injectable()
export class TestOrderLogService {
  private readonly logger = new Logger(TestOrderLogService.name);

  constructor(
    @InjectModel(TestOrderLog.name)
    private readonly logModel: Model<TestOrderLog>,
  ) {}

  async record(input: RecordTestOrderInput): Promise<void> {
    const appVersion = input.appVersion.trim().slice(0, 32);
    const shop = input.shop.trim().slice(0, 120);
    const runner = input.runner.trim().slice(0, 64);
    if (!appVersion || !shop || !runner) {
      this.logger.warn('test_order_log_refused reason=missing_required_field');
      return;
    }
    try {
      await this.logModel.create({
        occurred_at: input.occurredAt ?? new Date(),
        platform: input.platform,
        app_version: appVersion,
        shop,
        result: input.result,
        runner,
        ...(typeof input.offerId === 'number' &&
        Number.isSafeInteger(input.offerId) &&
        input.offerId > 0
          ? { offer_id: input.offerId }
          : {}),
        ...(input.note?.trim()
          ? { note: input.note.trim().slice(0, 240) }
          : {}),
      });
    } catch (error) {
      this.logger.warn(
        `test_order_log_write_failed reason=${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );
    }
  }
}
