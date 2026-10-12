/** Two rows of four on the drawing. */
const GRID_CELLS = 8;

/** Today's catch-all category, kept as the grid's last cell. */
const OTHERS = "Others";

export type SearchCategoryCell = { count: number; href: string; iconKey?: string | null; title: string };

/**
 * Search C's category grid (owner, 2026-10-11): today's categories, most shops
 * first (a tie keeps today's order), and "Others" as the last cell. A category
 * with no shops stays, as on the Categories page.
 */
export function searchCategoryGrid<T extends SearchCategoryCell>(rows: readonly T[]): T[] {
  const ranked = [...rows].sort((a, b) => b.count - a.count);
  const others = ranked.find((row) => row.title === OTHERS);
  if (!others) return ranked.slice(0, GRID_CELLS);
  return [...ranked.filter((row) => row !== others).slice(0, GRID_CELLS - 1), others];
}
