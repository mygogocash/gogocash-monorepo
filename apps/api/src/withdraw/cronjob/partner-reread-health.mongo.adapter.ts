import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { PartnerRereadHealthRecord } from 'src/withdraw/schemas/partner-reread-health.schema';

import type { PartnerRereadPartner } from './partner-reread-health';
import {
  PartnerRereadHealthPort,
  type PartnerRereadHealthStoredRow,
  type PartnerRereadHealthWrite,
} from './partner-reread-health.port';
import { PostgresPartnerRereadHealthAdapter } from './partner-reread-health.postgres.adapter';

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
  useFactory: (
    pool?: Pool | null,
    healthModel?: Model<PartnerRereadHealthRecord>,
  ): PartnerRereadHealthPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresPartnerRereadHealthAdapter(pool);
    }
    if (!healthModel) {
      throw new Error(
        'PartnerRereadHealthRecordModel is required when DATA_STORE is mongo',
      );
    }
    return new MongoPartnerRereadHealthAdapter(healthModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(PartnerRereadHealthRecord.name), optional: true },
  ],
};
