import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import type { AdminActor } from '../activity/admin-activity.actor';
import type {
  CreateTrackingTestOrderDto,
  UpdateTrackingTestOrderResultDto,
} from './dto/tracking-test-order.dto';
import {
  TRACKING_TEST_ORDER_RESULTS,
  TrackingTestOrder,
  type TrackingTestOrderPlatform,
  type TrackingTestOrderResult,
} from './schemas/tracking-test-order.schema';

const TRACKING_TEST_ORDERS_DEFAULT_LIMIT = 100;
export const TRACKING_TEST_ORDERS_MAX_LIMIT = 200;
/** Every read is bounded: a slow plan fails instead of holding the pool. */
const READ_MAX_TIME_MS = 3_000;
/** A test purchase is recorded on the day or later, never ahead of time. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;
/** The log starts with the B4 decision; an older date is a typo. */
const EARLIEST_TESTED_AT_MS = Date.parse('2026-01-01T00:00:00.000Z');
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** One row as the admin reads it. Who is a name, never an admin id. */
export type TrackingTestOrderView = {
  id: string;
  tested_at: string;
  platform: TrackingTestOrderPlatform;
  app_version: string;
  device?: string;
  shop_name: string;
  offer_id?: number;
  order_number?: string;
  result: TrackingTestOrderResult;
  conversion_id?: string;
  note?: string;
  recorded_by: string;
  result_updated_at?: string;
  result_updated_by?: string;
};

function trimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text;
}

function isoOf(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : undefined;
}

function testedAtOf(raw: unknown, now: Date): Date {
  const at = typeof raw === 'string' ? new Date(raw) : new Date(Number.NaN);
  const ms = at.getTime();
  if (
    Number.isNaN(ms) ||
    ms < EARLIEST_TESTED_AT_MS ||
    ms > now.getTime() + FUTURE_SLACK_MS
  ) {
    throw new BadRequestException({
      message:
        'Enter when the test purchase was made: a date from 2026 on, and not in the future.',
    });
  }
  return at;
}

export function toTrackingTestOrderView(
  row: Record<string, unknown>,
): TrackingTestOrderView {
  const device = trimmed(row.device);
  const orderNumber = trimmed(row.order_number);
  const conversionId = trimmed(row.conversion_id);
  const note = trimmed(row.note);
  const updatedAt = isoOf(row.result_updated_at);
  const updatedBy = trimmed(row.result_updated_by_label);
  return {
    id: String(row._id),
    tested_at: isoOf(row.tested_at) ?? '',
    platform: row.platform as TrackingTestOrderPlatform,
    app_version: String(row.app_version ?? ''),
    ...(device ? { device } : {}),
    shop_name: String(row.shop_name ?? ''),
    ...(typeof row.offer_id === 'number' ? { offer_id: row.offer_id } : {}),
    ...(orderNumber ? { order_number: orderNumber } : {}),
    result: row.result as TrackingTestOrderResult,
    ...(conversionId ? { conversion_id: conversionId } : {}),
    ...(note ? { note } : {}),
    recorded_by: String(row.recorded_by_label ?? ''),
    ...(updatedAt ? { result_updated_at: updatedAt } : {}),
    ...(updatedBy ? { result_updated_by: updatedBy } : {}),
  };
}

/**
 * #3133 B4: the admin test-order log. Staff bookkeeping: it reads and writes
 * only `tracking_test_orders`, never an order, a notice or an alert.
 */
@Injectable()
export class TrackingTestOrdersService {
  constructor(
    @InjectModel(TrackingTestOrder.name)
    private readonly model: Model<TrackingTestOrder>,
  ) {}

  async list(limitRaw?: number): Promise<TrackingTestOrderView[]> {
    const limit =
      typeof limitRaw === 'number' &&
      Number.isSafeInteger(limitRaw) &&
      limitRaw > 0
        ? Math.min(limitRaw, TRACKING_TEST_ORDERS_MAX_LIMIT)
        : TRACKING_TEST_ORDERS_DEFAULT_LIMIT;
    const rows = (await this.model
      .find({})
      .sort({ tested_at: -1, _id: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Record<string, unknown>[];
    return rows.map(toTrackingTestOrderView);
  }

  async record(
    input: CreateTrackingTestOrderDto,
    actor: AdminActor,
    now: Date = new Date(),
  ): Promise<TrackingTestOrderView> {
    const testedAt = testedAtOf(input.tested_at, now);
    const shopName = trimmed(input.shop_name);
    const appVersion = trimmed(input.app_version);
    if (!shopName || !appVersion) {
      throw new BadRequestException({
        message: 'Enter the app version and the shop of the test purchase.',
      });
    }
    const doc: Record<string, unknown> = {
      tested_at: testedAt,
      platform: input.platform,
      app_version: appVersion,
      shop_name: shopName,
      result: input.result ?? 'waiting',
    };
    for (const field of [
      'device',
      'order_number',
      'conversion_id',
      'note',
    ] as const) {
      const value = trimmed(input[field]);
      if (value) doc[field] = value;
    }
    if (input.offer_id !== undefined) doc.offer_id = input.offer_id;
    doc.recorded_by_id = actor.id;
    doc.recorded_by_label = actor.label;
    const created = await this.model.create(doc);
    return toTrackingTestOrderView(
      created.toObject() as unknown as Record<string, unknown>,
    );
  }

  async updateResult(
    id: string,
    input: UpdateTrackingTestOrderResultDto,
    actor: AdminActor,
    now: Date = new Date(),
  ): Promise<TrackingTestOrderView> {
    if (!OBJECT_ID_HEX.test(String(id))) {
      throw new BadRequestException({
        message: 'That test order id is not valid.',
      });
    }
    if (!TRACKING_TEST_ORDER_RESULTS.includes(input.result)) {
      throw new BadRequestException({
        message: 'Choose Waiting, Tracked or Not tracked.',
      });
    }
    const set: Record<string, unknown> = {
      result: input.result,
      result_updated_at: now,
      result_updated_by_id: actor.id,
      result_updated_by_label: actor.label,
    };
    const conversionId = trimmed(input.conversion_id);
    if (conversionId) set.conversion_id = conversionId;
    const note = trimmed(input.note);
    if (note) set.note = note;
    const update: Record<string, unknown> = mongoose.trusted({ $set: set });
    // A null clears the partner record link; an absent key leaves it as it is.
    if (input.conversion_id === null) update.$unset = { conversion_id: '' };
    const updated = (await this.model
      .findOneAndUpdate({ _id: new Types.ObjectId(id) }, update, {
        returnDocument: 'after',
        runValidators: true,
      })
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    if (!updated) {
      throw new NotFoundException({
        message: 'That test order was not found.',
      });
    }
    return toTrackingTestOrderView(updated);
  }
}
