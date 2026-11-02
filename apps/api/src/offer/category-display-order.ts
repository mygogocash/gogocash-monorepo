/**
 * #4216 — placed categories (`sort_order` set) first by index, then unplaced
 * oldest-first when both have `createdAt`. Missing timestamps keep relative
 * order (do not treat as epoch zero — that scrambled legacy fixture rows).
 * Shared by the category lists and #4968's terms category, so a brand whose
 * category name two categories share follows the first one the lists show.
 */
export function compareCategoriesByDisplayOrder(
  a: { sort_order?: number | null; createdAt?: Date | string | null },
  b: { sort_order?: number | null; createdAt?: Date | string | null },
): number {
  const aPlaced = typeof a.sort_order === 'number';
  const bPlaced = typeof b.sort_order === 'number';
  if (aPlaced && bPlaced && a.sort_order !== b.sort_order) {
    return (a.sort_order as number) - (b.sort_order as number);
  }
  if (aPlaced !== bPlaced) return aPlaced ? -1 : 1;
  if (a.createdAt == null || b.createdAt == null) return 0;
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
}
