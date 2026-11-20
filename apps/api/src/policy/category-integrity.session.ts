import type { ClientSession } from 'mongoose';

import type {
  CategoryNamesRow,
  CategoryRow,
  CategorySourceRow,
  LegacyAliasReservation,
} from './category-integrity.port';

/**
 * Transitional bridge for a caller that still owns the MongoDB session. Each
 * method joins that session and sends what the port's method of the same
 * name sends; it uses the session as given, in a transaction or not, as the
 * service did before the move, and lets a store error, a duplicate included,
 * leave as the store threw it.
 *
 * - The retire and purge handlers read the reference counts inside the
 *   lifecycle transaction they open themselves (#6462 Part 10 moves them).
 *   A call with no session reads through the port.
 * - `reserveLegacyCategoryRenameInSession` and
 *   `policyCategoryAssignmentInSession` run their reads and writes in the
 *   transaction of the caller that hands them its session (admin's and
 *   offer's media writes), until those callers take a token (#6402, #6463).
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

  // #6462 Part 9: the rename reservation and the assignment.

  abstract otherCategoryByNormalizedNameInSession(
    categoryId: unknown,
    normalized: string,
    session: ClientSession,
  ): Promise<CategoryRow | null>;

  abstract tombstonedAliasInSession(
    sourceKey: string,
    session: ClientSession,
  ): Promise<CategorySourceRow | null>;

  abstract inactiveAliasInSession(
    sourceKey: string,
    session: ClientSession,
  ): Promise<CategorySourceRow | null>;

  abstract aliasOfAnotherCategoryInSession(
    sourceKey: string,
    categoryId: unknown,
    session: ClientSession,
  ): Promise<CategorySourceRow | null>;

  abstract reserveLegacyAliasInSession(
    reservation: LegacyAliasReservation,
    session: ClientSession,
  ): Promise<void>;

  abstract touchActiveCategoryInSession(
    categoryId: unknown,
    session: ClientSession,
  ): Promise<CategoryRow | null>;

  abstract touchActiveCategoryByNameInSession(
    normalized: string,
    session: ClientSession,
  ): Promise<CategoryRow | null>;

  abstract retainedAliasInSession(
    sourceKey: string,
    session: ClientSession,
  ): Promise<CategorySourceRow | null>;
}
