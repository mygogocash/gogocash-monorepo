import { Injectable, type Provider } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import type { GoGoPassIndexInfo } from './gogopass-index.contract';
import { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';

/** MongoDB's NamespaceNotFound: the collection does not exist. */
function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

/**
 * #6404 Part 1b: the MongoDB side of `GoGoPassIndexReadinessPort`, and the
 * only part of the readiness check that touches the connection. The read is
 * the one `GoGoPassIndexReadinessService` sent before the move:
 * `connection.db.collection(name).indexes()`, one `listIndexes` command with
 * no option, and the same NamespaceNotFound test (code 26, or that code
 * name), now answered as `'missing'` instead of read by the service.
 *
 * Before the move the service failed closed before its first read when the
 * connection had no database; here that read rejects, and the service fails
 * closed with the same 503 and sends nothing. The method is `async`, so a
 * read that cannot even be built rejects too.
 */
@Injectable()
export class MongoGoGoPassIndexReadinessAdapter extends GoGoPassIndexReadinessPort {
  constructor(@InjectConnection() private readonly connection: Connection) {
    super();
  }

  async listIndexes(
    collectionName: string,
  ): Promise<GoGoPassIndexInfo[] | 'missing'> {
    const db = this.connection.db;
    if (!db) {
      throw new Error('The MongoDB connection has no database to read.');
    }
    try {
      return (await db
        .collection(collectionName)
        .indexes()) as GoGoPassIndexInfo[];
    } catch (error) {
      if (namespaceMissing(error)) return 'missing';
      throw error;
    }
  }
}

/** The readiness port, on MongoDB, for `RevenueCatConfigurationModule`. */
export const GOGOPASS_INDEX_READINESS_PORT_PROVIDER: Provider = {
  provide: GoGoPassIndexReadinessPort,
  useClass: MongoGoGoPassIndexReadinessAdapter,
};
