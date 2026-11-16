import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import {
  PushDevicePort,
  type PushDeviceChange,
  type PushDeviceRow,
  type PushDeviceUpsert,
} from './push-device.port';
import { PushDevice } from './schemas/push-device.schema';

/** MongoDB's duplicate-key code, read here as the old service read it. */
const DUPLICATE_KEY = 11000;

/** The update the device service built: `$set`, and `$unset` only when clearing. */
function updateOf(change: PushDeviceChange) {
  return {
    $set: change.set,
    ...(change.clearSubscription ? { $unset: { subscription: '' } } : {}),
  };
}

/**
 * `PushDevicePort` on MongoDB, the `pushdevices` collection. The queries are
 * the ones `NotificationPreferenceService` and `PushDeviceService` ran
 * themselves before the move.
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

  async upsertByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceUpsert> {
    try {
      const created = await this.deviceModel.findOneAndUpdate(
        { token },
        updateOf(change),
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      );
      return created
        ? { outcome: 'saved', row: created.toObject() as PushDeviceRow }
        : { outcome: 'none' };
    } catch (error) {
      if ((error as { code?: number })?.code === DUPLICATE_KEY) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }
  }

  async updateByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceRow | null> {
    const updated = await this.deviceModel.findOneAndUpdate(
      { token },
      updateOf(change),
      { returnDocument: 'after' },
    );
    return updated ? (updated.toObject() as PushDeviceRow) : null;
  }

  async deleteByTokenAndUser(
    token: string,
    userId: Types.ObjectId,
  ): Promise<boolean> {
    const result = await this.deviceModel.deleteOne({
      token,
      user_id: userId,
    });
    return (result?.deletedCount ?? 0) > 0;
  }
}

/** The push device port, on MongoDB, for a module's providers. */
export const PUSH_DEVICE_PORT_PROVIDER: Provider = {
  provide: PushDevicePort,
  useClass: MongoPushDeviceAdapter,
};
