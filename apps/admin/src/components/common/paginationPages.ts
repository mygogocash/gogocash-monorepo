export type PaginationPage = number | "ellipsis";

/** At or below this many pages, every page number is shown. */
const COLLAPSE_THRESHOLD = 20;

/**
 * The page numbers to show under a table, with the middle collapsed once the
 * list is long: `1 … 9 10 11 … 50`.
 *
 * Lifted out of OffersTable so the quest list shows the same control instead
 * of carrying a second copy of these rules. Two hand-written copies drift the
 * moment one of them is tweaked, and a pagination strip that disagrees with
 * itself between two pages of the same admin is the kind of thing nobody
 * files a bug for.
 */
export function paginationPages(
  current: number,
  totalPages: number,
): PaginationPage[] {
  if (totalPages < 1) return [];

  if (totalPages <= COLLAPSE_THRESHOLD) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }

  const pages: PaginationPage[] = [1];
  if (current > 3) pages.push("ellipsis");

  for (
    let page = Math.max(2, current - 1);
    page <= Math.min(totalPages - 1, current + 1);
    page++
  ) {
    if (!pages.includes(page)) pages.push(page);
  }

  if (current < totalPages - 2) pages.push("ellipsis");
  pages.push(totalPages);

  return pages;
}
