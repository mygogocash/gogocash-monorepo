import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  PartnerAppPort,
  type PartnerAppRow,
  type PartnerAppSeedFields,
  type StoredPartnerApp,
} from './partner-app.port';
import {
  PartnerApp,
  type PartnerAppDocument,
} from './schemas/partner-app.schema';

/**
 * `PartnerAppPort` on MongoDB, the `partner_apps` collection. The queries are
 * the ones `PartnerRegistryService` ran itself before the move. A hydrated
 * read stays hydrated (the schema's casts and defaults apply) and returns
 * `toObject()`.
 */
@Injectable()
export class MongoPartnerAppAdapter extends PartnerAppPort {
  constructor(
    @InjectModel(PartnerApp.name)
    private readonly partnerModel: Model<PartnerAppDocument>,
  ) {
    super();
  }

  async list(): Promise<StoredPartnerApp[]> {
    return (await this.partnerModel
      .find()
      .sort({ partner_key: 1 })
      .lean()) as unknown as StoredPartnerApp[];
  }

  async findByKey(partnerKey: string): Promise<StoredPartnerApp | null> {
    return (await this.partnerModel
      .findOne({ partner_key: partnerKey })
      .lean()) as unknown as StoredPartnerApp | null;
  }

  async insert(row: PartnerAppRow): Promise<StoredPartnerApp> {
    const doc = await this.partnerModel.create(row);
    return doc.toObject() as unknown as StoredPartnerApp;
  }

  async overwriteSeedFields(
    partnerKey: string,
    fields: PartnerAppSeedFields,
  ): Promise<StoredPartnerApp | null> {
    const doc = await this.partnerModel.findOneAndUpdate(
      { partner_key: partnerKey },
      {
        $set: {
          status: fields.status,
          identity: fields.identity,
          auth_mode: fields.auth_mode,
          actions: fields.actions,
          deeplink_key: fields.deeplink_key,
        },
      },
      { returnDocument: 'after' },
    );
    return doc ? (doc.toObject() as unknown as StoredPartnerApp) : null;
  }
}

/** The registry's port, on MongoDB, for a module's providers. */
export const PARTNER_APP_PORT_PROVIDER: Provider = {
  provide: PartnerAppPort,
  useClass: MongoPartnerAppAdapter,
};
