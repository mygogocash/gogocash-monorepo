/** #4703: the most rows one admin list page returns. */
const ADMIN_LIST_MAX_LIMIT = 100;
/** #4703: the page size when a request names none, 0, or not a number. */
const ADMIN_LIST_DEFAULT_LIMIT = 10;
/**
 * #4703: the last page served. Capped so that (page - 1) * limit stays a
 * safe integer.
 */
const ADMIN_LIST_MAX_PAGE = 1_000_000;

/**
 * #4703 / #5041: the page an admin list serves. These lists go to the viewer
 * tier and their rows carry members' emails or payout details, so one request
 * must never read the whole collection. Routes hand over `limit` and `page`
 * as the global ValidationPipe leaves them (`+value`: `limit=abc` arrives as
 * NaN and `limit=` as 0) or as their controller converted them, and MongoDB
 * reads a limit of 0 as no limit at all (a negative one as a single batch of
 * that many rows). Callers: GET /user (UserService.findAll), GET
 * /admin/withdraw-all and GET /admin/conversion-all (AdminService).
 *
 * - limit: a fraction is dropped; missing, 0 or not a number reads 10; a
 *   negative number reads 1; above 100 reads 100.
 * - page: a fraction is dropped; missing, below 1 or not a finite number
 *   reads 1; above 1,000,000 reads 1,000,000.
 */
export function adminListPaging(
  page: unknown,
  limit: unknown,
): { page: number; limit: number } {
  const requestedLimit = Math.trunc(Number(limit));
  const requestedPage = Math.trunc(Number(page));
  return {
    limit: Math.min(
      ADMIN_LIST_MAX_LIMIT,
      Math.max(1, requestedLimit || ADMIN_LIST_DEFAULT_LIMIT),
    ),
    page: Number.isFinite(requestedPage)
      ? Math.min(ADMIN_LIST_MAX_PAGE, Math.max(1, requestedPage))
      : 1,
  };
}
