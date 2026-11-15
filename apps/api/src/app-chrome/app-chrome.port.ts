import type {
  AppChromeFeatureBadge,
  AppChromeRowLike,
  AppChromeSlot,
} from '@gogocash/contracts';

/**
 * The app chrome's port of the data-access layer (Neon move, S1.5, #6395
 * Part 3). `AppChromeService` reads and writes the per-market cells only
 * through it; `MongoAppChromeAdapter` is the MongoDB side, and every adapter
 * runs the shared contract in `app-chrome.port.contract.ts`.
 *
 * A cell is one (market, slot) pair; the store holds at most one row for
 * each. Rows come back as stored, unchecked: `resolveAppChrome` and the
 * service drop what they do not recognise.
 */
export type StoredAppChromeCell = AppChromeRowLike & {
  updated_at?: unknown;
  updated_by?: unknown;
};

/** A cell to write, with when and by whom. */
export type AppChromeCell = {
  market: string;
  slot: AppChromeSlot;
  destination: string;
  updated_at: Date;
  updated_by: string;
};

export abstract class AppChromePort {
  /**
   * Every stored cell, in the order the cells were first written (an update
   * does not move a cell). The admin view lists them in this order.
   *
   * With `maxTimeMS`, the database stops the read at that limit and the read
   * throws: the product-access gate (#4921) reads with a limit and must
   * never wait longer or fall back. Without it, the read is not bounded. A
   * failed read always throws; it never answers with no cells.
   */
  abstract listCells(options?: {
    maxTimeMS?: number;
  }): Promise<StoredAppChromeCell[]>;

  /**
   * The launch seed: writes the cell only when its (market, slot) has no row.
   * A stored row keeps every field, so an operator's later choice is never
   * undone by the next boot, and two boots racing converge on one row.
   */
  abstract insertCellIfAbsent(cell: AppChromeCell): Promise<void>;

  /**
   * An admin's change: sets every field of the (market, slot) cell, adding
   * the row when there is none.
   */
  abstract upsertCell(
    cell: AppChromeCell & { badge: AppChromeFeatureBadge },
  ): Promise<void>;
}
