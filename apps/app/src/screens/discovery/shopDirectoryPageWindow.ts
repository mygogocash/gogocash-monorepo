/** Up to 7 pages show every number (as today); more show first, the page in view and last, so the bar fits a phone. */
const ALL_PAGES_UP_TO = 7;

/** The page numbers the page bar shows, with "gap" where pages are skipped. */
export function pageWindow(active: number, total: number): (number | "gap")[] {
  if (total <= ALL_PAGES_UP_TO) return Array.from({ length: total }, (_, index) => index + 1);
  const shown = [...new Set([1, active, total])]
    .filter((page) => page >= 1 && page <= total)
    .sort((a, b) => a - b);
  return shown.flatMap((page, index) => (index > 0 && page - shown[index - 1] > 1 ? ["gap" as const, page] : [page]));
}
