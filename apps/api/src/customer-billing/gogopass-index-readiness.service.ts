import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import {
  GOGOPASS_REQUIRED_INDEXES,
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
} from './gogopass-index.contract';

@Injectable()
export class GoGoPassIndexReadinessService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async assertReady(): Promise<void> {
    if (!this.connection.db) this.failClosed();
    const byCollection = new Map(
      GOGOPASS_REQUIRED_INDEXES.map((required) => [
        required.collection,
        GOGOPASS_REQUIRED_INDEXES.filter(
          (candidate) => candidate.collection === required.collection,
        ),
      ]),
    );
    try {
      for (const [collectionName, requiredIndexes] of byCollection) {
        let indexes: GoGoPassIndexInfo[];
        try {
          indexes = (await this.connection
            .db!.collection(collectionName)
            .indexes()) as GoGoPassIndexInfo[];
        } catch (error) {
          const mongoError = error as { code?: unknown; codeName?: unknown };
          if (
            mongoError?.code === 26 ||
            mongoError?.codeName === 'NamespaceNotFound'
          ) {
            this.failClosed();
          }
          throw error;
        }
        if (
          requiredIndexes.some(
            (required) =>
              !indexes.some((index) => gogopassIndexMatches(index, required)),
          )
        ) {
          this.failClosed();
        }
      }
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      this.failClosed();
    }
  }

  private failClosed(): never {
    throw new ServiceUnavailableException(
      'Membership storage is not ready. Run the controlled GoGoPass index migration before enabling billing.',
    );
  }
}
