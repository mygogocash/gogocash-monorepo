import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { opsCountIndexReady } from 'src/notification/email-count-index.migration';
import { emailCountsPipeline } from 'src/notification/notification-delivery.mongo.adapter';
import type {
  EmailCountGroup,
  EmailCountQuery,
} from 'src/notification/notification-delivery.port';

import { OpsAlertDeliveryPort } from './ops-alert-delivery.port';
import { OpsAlertDelivery } from './schemas/ops-alert-delivery.schema';

/**
 * `OpsAlertDeliveryPort` on MongoDB, the `opsalertdeliveries` collection. The
 * aggregate is the member ledger's (`emailCountsPipeline`), sent to this
 * collection as `AdminEmailCountsService` sent it before the move.
 */
@Injectable()
export class MongoOpsAlertDeliveryAdapter extends OpsAlertDeliveryPort {
  constructor(
    @InjectModel(OpsAlertDelivery.name)
    private readonly model: Model<OpsAlertDelivery>,
  ) {
    super();
  }

  async outcomeCountsByAlert(
    query: EmailCountQuery,
    options: { maxTimeMS: number },
  ): Promise<EmailCountGroup[]> {
    return await this.model
      .aggregate<EmailCountGroup>(emailCountsPipeline(query))
      .option({ maxTimeMS: options.maxTimeMS });
  }

  async countIndexReady(): Promise<boolean> {
    return opsCountIndexReady(this.model.collection);
  }
}

/** The ops alert delivery port, on MongoDB, for a module's providers. */
export const OPS_ALERT_DELIVERY_PORT_PROVIDER: Provider = {
  provide: OpsAlertDeliveryPort,
  useClass: MongoOpsAlertDeliveryAdapter,
};
