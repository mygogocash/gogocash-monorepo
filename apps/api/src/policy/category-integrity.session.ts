import type { ClientSession } from 'mongoose';

import type {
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
 * - `reserveLegacyCategoryRenameInSession` and
 *   `policyCategoryAssignmentInSession` run their reads and writes in the
 *   transaction of the caller that hands them its session (admin's and
 *   offer's media writes), until those callers take a token (#6402, #6463).
 *
 * #6462 Part 10 removed the four reference-count twins: the retire and the
 * purge now read the counts through the port, with their run's token.
 */
export abstract class CategoryIntegrityCallerSession {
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
