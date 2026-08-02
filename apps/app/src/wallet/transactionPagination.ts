/**
 * Wallet transaction paging (#1340).
 *
 * Deliberately a standalone, React-Native-free module: the clamping is the part
 * that can be wrong, so it lives where the fast source suite can test it
 * exhaustively without pulling the screen (and Flow-typed react-native) in.
 */

/**
 * Transactions per page. A shopper who cannot recall a brand, amount or status
 * has nothing to search for, so the history has to be browsable in bounded
 * chunks rather than one unbroken column.
 */
export const WALLET_TX_PAGE_SIZE = 20;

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
