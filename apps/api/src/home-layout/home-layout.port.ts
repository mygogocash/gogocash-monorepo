/**
 * The home layout's port of the data-access layer (Neon move, S1.5, #6395
 * Part 3). `HomeLayoutService` reads and writes the per-market layouts only
 * through it; `MongoHomeLayoutAdapter` is the MongoDB side, and every adapter
 * runs the shared contract in `home-layout.port.contract.ts`.
 *
 * The store holds at most one layout per market. A layout comes back as
 * stored, unchecked: `resolveHomeLayout` and the service drop what they do
 * not recognise.
 */
export type StoredHomeLayout = {
  market?: unknown;
  modules?: unknown;
  updated_at?: unknown;
  updated_by?: unknown;
};

/** A whole layout to write: the modules in order, when and by whom. */
export type HomeLayoutRecord = {
  market: string;
  modules: Array<{ id: string; state: string }>;
  updated_at: Date;
  updated_by: string;
};

export abstract class HomeLayoutPort {
  /** The stored layout of this exact market, or null. */
  abstract findByMarket(market: string): Promise<StoredHomeLayout | null>;

  /**
   * Replaces the market's layout with this one (every field, the module order
   * included), adding it when the market has none.
   */
  abstract replace(layout: HomeLayoutRecord): Promise<void>;
}
