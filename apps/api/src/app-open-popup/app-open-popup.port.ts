import type {
  AppOpenPopupDuration,
  AppOpenPopupPlatform,
} from './app-open-popup.contract';

/**
 * The app-open popup's port of the data-access layer (Neon move, S1.5, #6395
 * Part 4). `AppOpenPopupService` reads and writes the popup sets only through
 * it; `MongoAppOpenPopupAdapter` is the MongoDB side, and every adapter runs
 * the shared contract in `app-open-popup.port.contract.ts`.
 *
 * A market owns at most one set. The TH set has two spellings in the store:
 * a set whose market is TH, or the set saved before markets existed (the
 * legacy singleton, with no market). The TH methods hide which one is live.
 * Sets come back as stored, unchecked: the service maps every row
 * defensively.
 */
export type StoredAppOpenPopupSet = {
  key?: unknown;
  market?: unknown;
  popups?: unknown;
};

/** A popup to write, as `AppOpenPopupService` builds it from the request. */
export type AppOpenPopupRow = {
  popup_id: string;
  order: number;
  image_desktop: string;
  image_mobile: string;
  link: string;
  duration: AppOpenPopupDuration;
  start_date: string;
  end_forever: boolean;
  end_date: string;
  enabled: boolean;
  platforms: AppOpenPopupPlatform[];
};

export abstract class AppOpenPopupPort {
  /** The set whose market is this exact code, or null. */
  abstract findMarketSet(market: string): Promise<StoredAppOpenPopupSet | null>;

  /**
   * The TH set: the set whose market is TH; without one, the legacy
   * singleton; without either, null.
   */
  abstract findThSet(): Promise<StoredAppOpenPopupSet | null>;

  /**
   * Replaces the popups of this market's set (the whole array, in order),
   * adding the set when the market has none. Returns the set as stored after
   * the write.
   */
  abstract replaceMarketSet(
    market: string,
    popups: AppOpenPopupRow[],
  ): Promise<StoredAppOpenPopupSet | null>;

  /**
   * Replaces the popups of the TH set: the set whose market is TH when there
   * is one, otherwise the legacy singleton, added when absent (never with a
   * market). The other spelling is left as it is. Returns the set as stored
   * after the write.
   */
  abstract replaceThSet(
    popups: AppOpenPopupRow[],
  ): Promise<StoredAppOpenPopupSet | null>;
}
