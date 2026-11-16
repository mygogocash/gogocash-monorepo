import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AuthProviderAvailabilityPort,
  type AvailabilityCell,
  type AvailabilityIndexSpec,
  type AvailabilityStoredRow,
} from './auth-provider-availability.port';
import {
  AuthProviderAvailabilityEntry,
  type AuthProviderAvailabilityEntryDocument,
} from './schemas/auth-provider-availability.schema';

/**
 * `AuthProviderAvailabilityPort` on MongoDB, the
 * `auth_provider_availability` collection (#6396 Part 5). The queries are
 * the ones `AuthProviderAvailabilityService` ran itself before the move.
 * A token's write uses that token's session.
 */
@Injectable()
export class MongoAuthProviderAvailabilityAdapter extends AuthProviderAvailabilityPort {
  constructor(
    @InjectModel(AuthProviderAvailabilityEntry.name)
    private readonly entryModel: Model<AuthProviderAvailabilityEntryDocument>,
  ) {
    super();
  }

  async readRows(): Promise<AvailabilityStoredRow[]> {
    return (await this.entryModel
      .find()
      .lean()
      .exec()) as AvailabilityStoredRow[];
  }

  async writeCells(
    cells: readonly AvailabilityCell[],
    marketCode: string | undefined,
    actorId: string,
    tx: TransactionToken,
  ): Promise<void> {
    if (cells.length === 0) return;

    const updatedAt = new Date();
    const operations = cells.map(({ platform, provider, enabled }) => ({
      updateOne: {
        // `market: null` matches base rows, whose field is absent.
        filter: { platform, provider, market: marketCode ?? null },
        update: {
          $set: {
            platform,
            provider,
            ...(marketCode ? { market: marketCode } : {}),
            enabled,
            updated_at: updatedAt,
            updated_by: actorId,
          },
        },
        upsert: true,
      },
    }));

    try {
      await this.entryModel.bulkWrite(operations, {
        session: mongoSessionOf(tx),
      });
    } catch (error) {
      // The server has aborted the transaction. Poison the token so a
      // caller that swallows this error still cannot commit.
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async listIndexes(): Promise<AvailabilityIndexSpec[]> {
    const indexes = await this.entryModel.collection.indexes();
    return indexes.map((index) => ({
      name: index.name,
      key: index.key,
    }));
  }
}

/** The matrix port, on MongoDB, for the module's providers. */
export const AUTH_PROVIDER_AVAILABILITY_PORT_PROVIDER: Provider = {
  provide: AuthProviderAvailabilityPort,
  useClass: MongoAuthProviderAvailabilityAdapter,
};
