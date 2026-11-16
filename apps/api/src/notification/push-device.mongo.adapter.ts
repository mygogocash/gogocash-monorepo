import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { isMongoDuplicateKey } from 'src/data-access/transaction.mongo.adapter';
import {
  PushDevicePort,
  type PushDeviceChange,
  type PushDeviceRow,
  type PushDeviceUpsert,
} from './push-device.port';
import { PushDevice } from './schemas/push-device.schema';

function updateOf(change: PushDeviceChange) {
  return {
    $set: change.set,
    ...(change.unset.length > 0
      ? {
          $unset: Object.fromEntries(change.unset.map((field) => [field, ''])),
        }
      : {}),
  };
}

/**
 * `PushDevicePort` on MongoDB, the `pushdevices` collection. The queries are
 * the ones the five services ran themselves before the move.
 */
@Injectable()
export class MongoPushDeviceAdapter extends PushDevicePort {
  constructor(
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
  ) {
    super();
  }

  async findByUser(userId: Types.ObjectId): Promise<PushDeviceRow[]> {
    return (await this.deviceModel
      .find({ user_id: userId })
      .lean()) as unknown as PushDeviceRow[];
  }

  async findById(id: Types.ObjectId): Promise<PushDeviceRow | null> {
    return (await this.deviceModel
      .findById(id)
      .lean()) as unknown as PushDeviceRow | null;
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
      // An upsert that answers no row is treated like a lost race: the caller
      // applies the update, as the service did when `created` was null.
      return created
        ? { outcome: 'saved', row: created.toObject() as PushDeviceRow }
        : { outcome: 'duplicate' };
    } catch (error) {
      if (isMongoDuplicateKey(error)) return { outcome: 'duplicate' };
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

  async deleteById(id: Types.ObjectId): Promise<void> {
    await this.deviceModel.deleteOne({ _id: id });
  }

  async deleteByIds(ids: readonly Types.ObjectId[]): Promise<void> {
    await this.deviceModel.deleteMany({ _id: { $in: ids } });
  }

  async markEndpointsRefused(
    ids: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number> {
    const marked = await this.deviceModel.updateMany(
      {
        _id: { $in: ids },
        transport: 'web',
        endpoint_refused_at: { $exists: false },
      },
      { $set: { endpoint_refused_at: at } },
    );
    return Number(marked?.modifiedCount ?? 0);
  }
}

/** The device port, on MongoDB, for a module's providers. */
export const PUSH_DEVICE_PORT_PROVIDER: Provider = {
  provide: PushDevicePort,
  useClass: MongoPushDeviceAdapter,
};
