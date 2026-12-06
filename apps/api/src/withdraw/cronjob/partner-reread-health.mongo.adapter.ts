import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { PartnerRereadHealthRecord } from 'src/withdraw/schemas/partner-reread-health.schema';

import type { PartnerRereadPartner } from './partner-reread-health';
import {
  PartnerRereadHealthPort,
  type PartnerRereadHealthStoredRow,
  type PartnerRereadHealthWrite,
} from './partner-reread-health.port';

/**
 * #6405 Part 18: the only file that holds the PartnerRereadHealthRecord
 * model. Each method sends the query `PartnerRereadHealthService` sent on
 * main, call for call.
 */
@Injectable()
export class MongoPartnerRereadHealthAdapter extends PartnerRereadHealthPort {
  constructor(
    @InjectModel(PartnerRereadHealthRecord.name)
    private readonly healthModel: Model<PartnerRereadHealthRecord>,
  ) {
    super();
  }

  async findHealth(
    partner: PartnerRereadPartner,
  ): Promise<PartnerRereadHealthStoredRow | null> {
    return this.healthModel
      .findById(partner)
      .lean<PartnerRereadHealthStoredRow>()
      .exec();
  }

  async writeHealth(
    partner: PartnerRereadPartner,
    fields: PartnerRereadHealthWrite,
  ): Promise<void> {
    await this.healthModel.updateOne(
      { _id: partner },
      { $set: fields },
      { upsert: true },
    );
  }
}

export const PARTNER_REREAD_HEALTH_PORT_PROVIDER: Provider = {
  provide: PartnerRereadHealthPort,
  useClass: MongoPartnerRereadHealthAdapter,
};
