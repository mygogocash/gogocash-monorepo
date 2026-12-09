import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { ADMIN_V2_MEMBER_MESSAGE_CHANNELS } from '@gogocash/contracts';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import {
  MEMBER_MESSAGES_MAX_TIME_MS,
  MemberMessagesPort,
  type MemberMessageRow,
  type MemberMessagesPageQuery,
  type MemberMessagesQuery,
} from './member-messages.port';
import { PostgresMemberMessagesAdapter } from './member-messages.postgres.adapter';

/**
 * The fields the read takes. Never `vars` (the in-app row's amount, merchant
 * and reason), never `idempotency_key` (it names the withdrawal or order the
 * message was about), never `user_id` (the route already names the member).
 */
const READ_FIELDS =
  'event_key channel status provider_error_kind provider_message_id provider_outcome sent_at createdAt';

const CHANNELS: readonly string[] = ADMIN_V2_MEMBER_MESSAGE_CHANNELS;

type Stored = Omit<MemberMessageRow, '_id'> & { _id: unknown };

/**
 * #6402 Part 7: the MongoDB side of `MemberMessagesPort`, and the only file of
 * the Messages tab that injects a model. The two reads are the ones
 * `MemberMessagesService` sent before the move: the same filter, projection,
 * sort, skip, limit, `maxTimeMS`, lean read and `.exec()`.
 *
 * Bounded: the member's id and the channel are the head of the ledger's
 * `{ user_id, channel, createdAt }` index (and `{ user_id, createdAt }` covers
 * the member alone), and the sort's `_id` tail keeps paging stable when two
 * rows share a time.
 *
 * `messageRows` is a plain function, not `async`: it calls the model at once,
 * so a page read that cannot even be built throws before the service starts
 * the count, as the service's own `Promise.all` array did.
 */
@Injectable()
export class MongoMemberMessagesAdapter extends MemberMessagesPort {
  constructor(
    @InjectModel(NotificationDelivery.name)
    private readonly deliveryModel: Model<NotificationDelivery>,
  ) {
    super();
  }

  messageRows(query: MemberMessagesPageQuery): Promise<MemberMessageRow[]> {
    return this.deliveryModel
      .find(filterOf(query))
      .select(READ_FIELDS)
      .sort({ createdAt: -1, _id: -1 })
      .skip((query.page - 1) * query.limit)
      .limit(query.limit)
      .maxTimeMS(MEMBER_MESSAGES_MAX_TIME_MS)
      .lean()
      .exec()
      .then((rows) =>
        (rows as unknown as Stored[]).map((row) => ({
          ...row,
          _id: String(row._id),
        })),
      );
  }

  countMessages(query: MemberMessagesQuery): Promise<number> {
    return this.deliveryModel
      .countDocuments(filterOf(query))
      .maxTimeMS(MEMBER_MESSAGES_MAX_TIME_MS)
      .exec();
  }
}

function filterOf(query: MemberMessagesQuery): Record<string, unknown> {
  return {
    user_id: new Types.ObjectId(query.memberId),
    channel: query.channel ?? { $in: [...CHANNELS] },
  };
}

/** The Messages tab's port, switching between MongoDB and PostgreSQL via `DATA_STORE`. */
export const MEMBER_MESSAGES_PORT_PROVIDER: Provider = {
  provide: MemberMessagesPort,
  useFactory: (
    pool?: Pool | null,
    deliveryModel?: Model<NotificationDelivery>,
  ): MemberMessagesPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMemberMessagesAdapter(pool);
    }
    if (!deliveryModel) {
      throw new Error(
        'NotificationDelivery Mongoose model is required when DATA_STORE is not postgres',
      );
    }
    return new MongoMemberMessagesAdapter(deliveryModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(NotificationDelivery.name), optional: true },
  ],
};
