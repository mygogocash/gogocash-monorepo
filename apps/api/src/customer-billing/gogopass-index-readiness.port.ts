import type { GoGoPassIndexInfo } from './gogopass-index.contract';

/**
 * GoGoPassIndexReadinessPort: the data-access port of
 * `GoGoPassIndexReadinessService` (#6404 Part 1b). The service reads the
 * store only through it, and `MongoGoGoPassIndexReadinessAdapter` is the
 * MongoDB side; every adapter runs `customer-billing.port.contract.ts`.
 * Nothing here writes.
 *
 * Its one method is the raw index read the service sent before the move, one
 * collection at a time, call for call. Which indexes count as ready
 * (`gogopassIndexMatches` over `GOGOPASS_REQUIRED_INDEXES`), the order of the
 * collections, the stop at the first collection that fails and the 503 all
 * stay in the service.
 *
 * The method never logs. It never answers an empty list for a store that is
 * down: a failed listing rejects with the store's own error, unchanged.
 */
export abstract class GoGoPassIndexReadinessPort {
  /**
   * The indexes of `collectionName`, each as the store lists it: its `name`,
   * its `key` with the fields in their stored order, and each option it was
   * built with (`unique`, `partialFilterExpression`, `sparse`, `hidden`,
   * `expireAfterSeconds`, `collation`), an option it was not built with being
   * absent. The list holds every index of that collection and none of any
   * other collection, in the store's own order.
   *
   * `'missing'` when the collection does not exist. Any other failure,
   * including a store with no database to read, rejects.
   */
  abstract listIndexes(
    collectionName: string,
  ): Promise<GoGoPassIndexInfo[] | 'missing'>;
}
