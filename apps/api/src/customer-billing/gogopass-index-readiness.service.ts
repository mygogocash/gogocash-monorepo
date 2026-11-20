import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  GOGOPASS_REQUIRED_INDEXES,
  gogopassIndexMatches,
} from './gogopass-index.contract';
import { GoGoPassIndexReadinessPort } from './gogopass-index-readiness.port';

/**
 * Fails closed (503) unless every index in GOGOPASS_REQUIRED_INDEXES is in
 * place, reading one collection at a time through GoGoPassIndexReadinessPort
 * (#6404 Part 1b) and stopping at the first collection that fails: an index
 * missing or different, the collection missing, or a listing that fails.
 */
@Injectable()
export class GoGoPassIndexReadinessService {
  constructor(private readonly indexes: GoGoPassIndexReadinessPort) {}

  async assertReady(): Promise<void> {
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
        const indexes = await this.indexes.listIndexes(collectionName);
        if (indexes === 'missing') this.failClosed();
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
