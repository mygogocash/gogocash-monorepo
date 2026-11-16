import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { PushDevicePort } from './push-device.port';
import { PushDevice } from './schemas/push-device.schema';

/**
 * `PushDevicePort` on MongoDB, the `pushdevices` collection. The query is the
 * one `NotificationPreferenceService` ran itself before the move.
 */
@Injectable()
export class MongoPushDeviceAdapter extends PushDevicePort {
  constructor(
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
  ) {
    super();
  }

  async hasAnyFor(userId: Types.ObjectId): Promise<boolean> {
    return Boolean(await this.deviceModel.exists({ user_id: userId }));
  }
}

/** The push device port, on MongoDB, for a module's providers. */
export const PUSH_DEVICE_PORT_PROVIDER: Provider = {
  provide: PushDevicePort,
  useClass: MongoPushDeviceAdapter,
};
