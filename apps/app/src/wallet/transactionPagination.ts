/**
 * Wallet transaction paging (#1340, resized + summarised in #1420).
 *
 * Deliberately a standalone, React-Native-free module: the clamping and the
 * summary formatting are the parts that can be wrong, so they live where the
 * fast source suite can test them exhaustively without pulling the screen (and
 * Flow-typed react-native) in.
 */

/**
 * Transactions per page.
 *
 * Each row is tall — brand, date, product line, Conversion ID, Order ID, amount
 * and status — so the count is set by how much of one page a shopper can scan
 * before losing their place, not by how many rows fit a desktop table. #1420
 * dropped this from 20 to 15 after the taller identifier slots landed.
 */
export const WALLET_TX_PAGE_SIZE = 15;

/**
 * Summary shown beside the page controls: "Page 2 of 14 · 203 transactions".
 *
 * One template rather than concatenated fragments so a translator controls the
 * whole phrase — Thai does not order "page N of M" the way English does, and a
 * `${tc("Page")} ${n}` composition gives them no way to fix that.
 */
export const WALLET_TX_PAGE_SUMMARY_TEMPLATE =
  "Page {page} of {pageCount} · {total} transactions";

export interface WalletTransactionPage<T> {
  pageCount: number;
  pageRows: readonly T[];
  safePage: number;
}

/**
 * Resolve a requested page against the current result set.
 *
 * The wallet filters recompute the row set on every render, so a page number
 * held in state can outlive the results it referred to — a shopper on page 3
 * who then types a search matching four transactions. Clamping here means an
 * out-of-range page can never reach the renderer: an empty page is
 * unrepresentable rather than corrected after the fact.
 *
 * Zero, negative and non-finite requests resolve to page 1.
 */
export function paginateWalletTransactions<T>(
  rows: readonly T[],
  requestedPage: number,
  pageSize: number = WALLET_TX_PAGE_SIZE,
): WalletTransactionPage<T> {
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const requested = Math.trunc(requestedPage) || 1;
  const safePage = Math.min(Math.max(requested, 1), pageCount);
  const start = (safePage - 1) * pageSize;

  return { pageCount, pageRows: rows.slice(start, start + pageSize), safePage };
}

/**
 * Whether the page controls are worth rendering at all (#1420).
 *
 * A single page of results has nowhere to go, so a "Page 1 of 1" toolbar is
 * pure noise — and an empty result set already renders the empty illustration.
 * Both cases hide the controls; the caller renders nothing.
 */
export function shouldShowWalletPagination(rowCount: number): boolean {
  return rowCount > WALLET_TX_PAGE_SIZE;
}

// Grouped thousands, Arabic digits in both locales — matches how the quest
// counters and the transaction amounts already read in Thai. Constructed per
// call like `questRankMapper.formatCount`, so a runtime without Intl fails at
// the call site rather than when this module is first imported.
function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
    value,
  );
}

/**
 * Fill the (already translated) summary template with the live figures.
 *
 * Takes the template as an argument rather than translating internally so this
 * stays pure and React-free; the screen passes `tc(WALLET_TX_PAGE_SUMMARY_TEMPLATE)`.
 * Placeholders are replaced globally so a translation that repeats one still
 * renders a number instead of leaking `{total}` to the shopper.
 */
export function formatWalletPageSummary(
  template: string,
  values: { page: number; pageCount: number; total: number },
): string {
  return template
    .replaceAll("{page}", formatCount(values.page))
    .replaceAll("{pageCount}", formatCount(values.pageCount))
    .replaceAll("{total}", formatCount(values.total));
}
