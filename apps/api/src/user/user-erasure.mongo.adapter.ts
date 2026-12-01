import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { UserErasurePort, type ErasureDeleteCount } from './user-erasure.port';

/** Erasure sends the existing delete filters and keeps the original store errors. */
@Injectable()
export class MongoUserErasureAdapter extends UserErasurePort {
  constructor(
    @InjectModel(QuestTaskActivity.name)
    private readonly questActivity: Model<QuestTaskActivity>,
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethods: Model<WithdrawMethod>,
    @Optional()
    @InjectModel(DataExportClaim.name)
    private readonly claims?: Model<DataExportClaim>,
    @Optional()
    @InjectModel(NotificationDelivery.name)
    private readonly deliveries?: Model<NotificationDelivery>,
    @Optional()
    @InjectModel(PushDevice.name)
    private readonly devices?: Model<PushDevice>,
    @Optional()
    @InjectModel(NotificationPreference.name)
    private readonly preferences?: Model<NotificationPreference>,
    @Optional()
    @InjectModel(PushOutbox.name)
    private readonly retries?: Model<PushOutbox>,
  ) {
    super();
  }

  async deleteQuestActivity(actorKey: string): Promise<ErasureDeleteCount> {
    const result = await this.questActivity.deleteMany({ actor_key: actorKey });
    return { deletedCount: result.deletedCount ?? 0 };
  }

  async deleteWithdrawMethods(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    const result = await this.withdrawMethods.deleteMany({ user_id: userId });
    return { deletedCount: result.deletedCount ?? 0 };
  }

  async deleteDataExportClaim(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    const result = await this.claims?.deleteMany({ _id: userId });
    return { deletedCount: result?.deletedCount ?? 0 };
  }

  async deleteNotificationLedger(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    const result = await this.deliveries?.deleteMany({ user_id: userId });
    return { deletedCount: result?.deletedCount ?? 0 };
  }

  async deletePushDevices(userId: Types.ObjectId): Promise<ErasureDeleteCount> {
    const result = await this.devices?.deleteMany({ user_id: userId });
    return { deletedCount: result?.deletedCount ?? 0 };
  }

  async deleteNotificationPreferences(
    userId: Types.ObjectId,
  ): Promise<ErasureDeleteCount> {
    const result = await this.preferences?.deleteMany({ user_id: userId });
    return { deletedCount: result?.deletedCount ?? 0 };
  }

  async deletePushRetries(userId: Types.ObjectId): Promise<ErasureDeleteCount> {
    const result = await this.retries?.deleteMany({ user_id: userId });
    return { deletedCount: result?.deletedCount ?? 0 };
  }
}

export const USER_ERASURE_PORT_PROVIDER: Provider = {
  provide: UserErasurePort,
  useClass: MongoUserErasureAdapter,
};
