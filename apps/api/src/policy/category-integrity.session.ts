import type { ClientSession } from 'mongoose';

import type { CategoryNamesRow } from './category-integrity.port';

/**
 * Transitional bridge for a caller that still owns the MongoDB session: the
 * retire and purge handlers read the reference counts inside the lifecycle
 * transaction they open themselves (#6462 Part 10 moves them). Each read joins
 * that session and answers what the port's read of the same name answers. A
 * call with no session reads through the port.
 */
export abstract class CategoryIntegrityCallerSession {
  abstract categoryNamesInSession(
    categoryId: unknown,
    session: ClientSession,
  ): Promise<CategoryNamesRow | null>;

  abstract aliasKeysInSession(
    categoryId: unknown,
    session: ClientSession,
  ): Promise<unknown[]>;

  abstract offerIdsByPolicyCategoryInSession(
    categoryIdText: string,
    session: ClientSession,
  ): Promise<unknown[]>;

  abstract offerIdsByNormalizedCategoryInSession(
    keys: string[],
    session: ClientSession,
  ): Promise<unknown[]>;
}
