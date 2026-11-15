import type { TransactionToken } from 'src/data-access/transaction.port';

import type { StoredFloatingWidgetRow } from './floating-widget.mapping';

/**
 * The floating widget's port of the data-access layer (Neon move, S1.5,
 * #6395 Part 4). `FloatingWidgetService` reads and writes the per-market sets
 * only through it; `MongoFloatingWidgetAdapter` is the MongoDB side, and
 * every adapter runs the shared contract in
 * `floating-widget.port.contract.ts`.
 *
 * A market owns at most one set, keyed on its code. A set comes back as
 * stored, unchecked: the mapping re-checks every widget it reads.
 *
 * A replace runs only inside a transaction (`TransactionPort.run`), so the
 * set never changes without the admin activity row the service writes in the
 * same transaction.
 */
export type StoredFloatingWidgetSet = {
  key?: unknown;
  market?: unknown;
  widgets?: unknown;
};

export abstract class FloatingWidgetPort {
  /**
   * The stored set of this exact market, or null. With `tx`, the read runs
   * inside that transaction and sees its writes.
   */
  abstract findSet(
    market: string,
    tx?: TransactionToken,
  ): Promise<StoredFloatingWidgetSet | null>;

  /**
   * Inside `tx`: replaces the market's widgets with these (the whole array,
   * in order), adding the set when the market has none. The store checks each
   * widget against its rules and throws on one it refuses. Returns the set as
   * stored after the write.
   */
  abstract replaceWidgets(
    market: string,
    widgets: StoredFloatingWidgetRow[],
    tx: TransactionToken,
  ): Promise<StoredFloatingWidgetSet | null>;
}
