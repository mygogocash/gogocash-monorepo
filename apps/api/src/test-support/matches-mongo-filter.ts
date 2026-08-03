import { Types } from 'mongoose';

/**
 * Minimal Mongo query matcher for tests, expressive enough to evaluate the
 * predicates these specs' production filters actually send: top-level
 * equality, `$or`, `$exists`, `$ne`, `$nin`, and `ObjectId` equality. Used so a stubbed
 * filter-dependent lookup proves the *shape* of the filter, not just
 * whatever a hardcoded `mockResolvedValue` says — a stub that always
 * resolves truthy would pass equally well against a buggy filter.
 *
 * A missing or null `doc` never matches: a row deleted between a claim and
 * its re-check must fail closed, not throw or silently match.
 */
export function matchesMongoFilter(
  filter: Record<string, unknown>,
  doc: Record<string, unknown> | null | undefined,
): boolean {
  if (!doc) return false;
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Record<string, unknown>[]).some((clause) =>
        matchesMongoFilter(clause, doc),
      );
    }
    if (
      condition !== null &&
      typeof condition === 'object' &&
      '$exists' in (condition as Record<string, unknown>)
    ) {
      const present = key in doc && doc[key] !== undefined;
      return present === (condition as { $exists: boolean }).$exists;
    }
    if (
      condition !== null &&
      typeof condition === 'object' &&
      '$ne' in (condition as Record<string, unknown>)
    ) {
      return doc[key] !== (condition as { $ne: unknown }).$ne;
    }
    if (
      condition !== null &&
      typeof condition === 'object' &&
      '$nin' in (condition as Record<string, unknown>)
    ) {
      return !(condition as { $nin: unknown[] }).$nin.includes(doc[key]);
    }
    const value = doc[key];
    if (
      value instanceof Types.ObjectId &&
      condition instanceof Types.ObjectId
    ) {
      return value.equals(condition);
    }
    return value === condition;
  });
}
