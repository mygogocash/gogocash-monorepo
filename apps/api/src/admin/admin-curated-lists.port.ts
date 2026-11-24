import type {
  LandingRailConfigLike,
  NormalizedLandingRail,
} from 'src/offer/landing-rail.contract';

/**
 * AdminCuratedListsPort: the data-access port of the curated home-page lists
 * of the root file `admin/admin.service.ts` (#6402 Part 27b): the landing
 * rails, and the offer read that checks which offers a curated list may name
 * (the check the Top brands save shares). `AdminService` reads and writes the
 * landing rails only through it, and `MongoAdminCuratedListsAdapter` is the
 * MongoDB side; every adapter runs `admin-curated-lists.port.contract.ts`.
 * Top brands' own reads and writes are Part 27c.
 *
 * Each method is one call the service sent before the move, call for call.
 * The rails and the offers belong to the offer module; the admin service
 * reads and writes them here as it did before the move (#6402 question 2,
 * option A). Who may read or write a rail is decided in the service and is
 * not changed here.
 *
 * Rows: no store document and no BSON value crosses the port. An id leaves as
 * its text (24 lower-case hex characters for an ObjectId), wherever it sits in
 * the row; dates stay dates, and every other stored value is answered as
 * stored. An offer id is taken as the admin sent it: the store casts it, so
 * an upper-case id finds its offer, and an id that cannot be an offer's id
 * rejects the read that names it.
 *
 * Failures: a store failure rejects; no method answers an empty list or
 * `'written'` for a database that is down. No method throws at once, and none
 * logs.
 */

/**
 * Which rails a read, a delete or a write means:
 * - `every-market`: every rail, whatever its market, a rail with no market
 *   (or a null one) included;
 * - `market`: the rails of that market only, matched exactly.
 */
export type RailScope =
  | { readonly by: 'every-market' }
  | { readonly by: 'market'; readonly market: string };

/**
 * A stored rail as stored: every stored field, no default filled in, its ids
 * as text. The rail fields the service reads are named, as stored values.
 */
export type LandingRailRow = { readonly _id: string } & Readonly<
  LandingRailConfigLike & Record<string, unknown>
>;

/**
 * An offer as the rails read shows it: every stored field, a field the offer
 * schema does not name included, with the schema's defaults for the paths the
 * row lacks and each stored value cast to its path's type; its ids as text.
 */
export type RailOfferRow = {
  readonly _id: string;
  readonly commission_store?: unknown;
  readonly product_type?: unknown;
} & Readonly<Record<string, unknown>>;

/** What the curated-list check reads of an offer: these fields, the ones the row stores. */
export type CuratableOfferRow = {
  readonly _id: string;
  readonly disabled?: boolean | null;
  readonly status?: unknown;
  readonly countries_iso?: readonly string[] | null;
  readonly countries?: string | null;
};

/** What a rail write did: wrote (an update or an insert), or met a second rail of one key. */
export type RailWriteResult = 'written' | 'duplicate';

export abstract class AdminCuratedListsPort {
  /**
   * The rails a scope means, in the order the store holds them (the service
   * sorts them), or an empty list when it holds none.
   */
  abstract landingRails(scope: RailScope): Promise<LandingRailRow[]>;

  /**
   * Deletes every rail of the scope whose id is not in `keepRailIds`; an empty
   * list deletes every rail of the scope. Deletes no other rail.
   */
  abstract removeLandingRailsExcept(
    scope: RailScope,
    keepRailIds: readonly string[],
  ): Promise<void>;

  /**
   * Sets the rail's id, title, emoji, link, card variant, position, enabled
   * flag and three brand lists (and, in a market scope, its market) on the
   * rail of that id in the scope, and stamps `updatedAt`; changes no other
   * field of it and no other rail. In the every-market scope the rail written
   * is the one of that id whose market sorts first, a rail with no market
   * first. With no rail of that id in the scope, inserts one holding those
   * fields, the scope's market (Thailand's, `TH`, for the every-market
   * scope), `createdAt` and `updatedAt`.
   *
   * Answers `'duplicate'`, and writes nothing, when the store refuses the
   * write as a second row of a unique key (two saves racing to insert one
   * rail); `'written'` otherwise. Any other failure rejects.
   */
  abstract writeLandingRail(
    scope: RailScope,
    rail: NormalizedLandingRail,
  ): Promise<RailWriteResult>;

  /**
   * The offers of these ids, each once, in no promised order (the service
   * keys them by id). An id no offer has answers nothing.
   */
  abstract railOffers(offerIds: readonly string[]): Promise<RailOfferRow[]>;

  /**
   * The id, disabled flag, status and markets of the offers of these ids,
   * each once, in no promised order; no other field. An id no offer has
   * answers nothing.
   */
  abstract curatableOffers(
    offerIds: readonly string[],
  ): Promise<CuratableOfferRow[]>;
}
