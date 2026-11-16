import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  PartnerCircuitBreakerEventPort,
  type PartnerCircuitBreakerEventRow,
} from './partner-circuit-breaker-event.port';
import {
  PartnerCircuitBreakerEvent,
  type PartnerCircuitBreakerEventDocument,
} from './schemas/partner-circuit-breaker-event.schema';

/**
 * `PartnerCircuitBreakerEventPort` on MongoDB, the
 * `partner_circuit_breaker_events` collection. The query is the one
 * `PartnerCircuitBreakerService` ran itself before the move.
 */
@Injectable()
export class MongoPartnerCircuitBreakerEventAdapter extends PartnerCircuitBreakerEventPort {
  constructor(
    @InjectModel(PartnerCircuitBreakerEvent.name)
    private readonly breakerModel: Model<PartnerCircuitBreakerEventDocument>,
  ) {
    super();
  }

  async insert(row: PartnerCircuitBreakerEventRow): Promise<string> {
    const doc = await this.breakerModel.create({
      partner_key: row.partner_key,
      action_key: row.action_key,
      reason: row.reason,
      day_utc: row.day_utc,
      attempted_points: row.attempted_points,
      cap_points: row.cap_points,
      detail: row.detail,
    });
    const rawId = (doc as unknown as { _id: Types.ObjectId | string })._id;
    return typeof rawId === 'string' ? rawId : rawId.toString();
  }
}

/** The breaker's port, on MongoDB, for a module's providers. */
export const PARTNER_CIRCUIT_BREAKER_EVENT_PORT_PROVIDER: Provider = {
  provide: PartnerCircuitBreakerEventPort,
  useClass: MongoPartnerCircuitBreakerEventAdapter,
};
