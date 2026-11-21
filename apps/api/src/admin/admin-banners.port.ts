/**
 * AdminBannersPort: the data-access port of the banner methods of the root
 * file `admin/admin.service.ts` (#6402 Part 27): the home banner, the page
 * banners and the legacy all-brand banner. `AdminService` reads and writes
 * the three banner collections only through it, and
 * `MongoAdminBannersAdapter` is the MongoDB side; every adapter runs
 * `admin-banners.port.contract.ts`.
 *
 * Each method is one call the service sent before the move, call for call.
 * The banners belong to the offer module; the admin service reads and writes
 * them here as it did before the move (#6402 question 2, option A). Who may
 * read or write a banner is decided in the service and is not changed here.
 *
 * Rows: a banner answers as the stored document read it. That is every
 * stored field (the dates as dates), with the schema's default for a link
 * (`''`) or a link kind (`'external'`) the row lacks, and `_id` as text: 24
 * lower-case hex characters for an ObjectId. A slot that names a row by id
 * takes that text back.
 *
 * Order: with several rows a slot matches, the first one stored answers or is
 * written. Failures: a store failure rejects, a write the store refuses (a
 * second row for a unique market or target) included; no method answers null
 * or resolves for a database that is down. No method throws at once, and
 * none logs.
 */

/**
 * Which home banner a read or a write means:
 * - `market`: the row of that market;
 * - `untagged`: a row with no market at all (a stored null is a market here,
 *   not untagged);
 * - `id`: the row with that id.
 */
export type HomeBannerSlot =
  | { readonly by: 'market'; readonly market: string }
  | { readonly by: 'untagged' }
  | { readonly by: 'id'; readonly id: string };

/**
 * Which page banner a read or a write means:
 * - `market`: the row of that target and market;
 * - `untagged`: a row of that target with no market at all (a stored null is
 *   a market here, not untagged);
 * - `id`: the row with that id, whatever its target.
 */
export type PageBannerSlot =
  | { readonly by: 'market'; readonly target: string; readonly market: string }
  | { readonly by: 'untagged'; readonly target: string }
  | { readonly by: 'id'; readonly id: string };

/** A stored banner as the routes read it (see "Rows" above). */
export type BannerRow = { readonly _id: string } & Readonly<
  Record<string, unknown>
>;

/** The fields one write sets, in the order the service built them. */
export type BannerFields = Readonly<Record<string, unknown>>;

export abstract class AdminBannersPort {
  /** The home banner a slot means, or null when no row matches it. */
  abstract homeBanner(slot: HomeBannerSlot): Promise<BannerRow | null>;

  /**
   * Sets `fields` on the home banner a slot means; with no such row, inserts
   * one. The inserted row holds the slot's market, or its id, beside
   * `fields`; an untagged slot inserts a row with no market. Every write
   * stamps `updatedAt`, and an insert also `createdAt`.
   */
  abstract writeHomeBanner(
    slot: HomeBannerSlot,
    fields: BannerFields,
  ): Promise<void>;

  /** The page banner a slot means, or null when no row matches it. */
  abstract pageBanner(slot: PageBannerSlot): Promise<BannerRow | null>;

  /**
   * Sets `fields` on the page banner a slot means; with no such row, inserts
   * one, holding the slot's target and market (or only its target, for an
   * untagged slot, or its id) beside `fields`. Stamps as `writeHomeBanner`.
   */
  abstract writePageBanner(
    slot: PageBannerSlot,
    fields: BannerFields,
  ): Promise<void>;

  /** The first stored legacy all-brand banner, or null when there is none. */
  abstract legacyAllBrandBanner(): Promise<BannerRow | null>;
}
