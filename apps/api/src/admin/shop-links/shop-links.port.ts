/**
 * #6402 Part 30: the store of the admin Shops page. `ShopLinksService` (the
 * list, one shop, the programmes a shop can link to, a create and an edit)
 * and `ShopLinksXtraImportService` (the Commissions Xtra import) reach it only
 * through this port; `MongoShopLinksAdapter` is the only file that holds the
 * four models (ShopLink, Offer, Conversion and InvolveShop).
 *
 * Ids from a request cross the port as text. Ids read from the store come
 * back, and go back in, as the store holds them. Rows come back plain, every
 * field as the store holds it, with nothing added or dropped. A store failure
 * rejects: no method answers empty, zero, null or false when the store fails.
 *
 * A unique key that refuses a write outside a transaction is a named result
 * (`'duplicate'`). Inside a transaction (`importXtraShops`) it ends the run
 * with `DuplicateKeyError`, as `TransactionPort` states.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { ShopLinkSource } from './schemas/shop-link.schema';
import type { ProgrammeForShop, ShopMarketplace } from './shop-link.rules';

/** A stored shop link: plain, every stored field, each value as stored. */
export type ShopLinkRow = Readonly<{
  _id: unknown;
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  shop_key?: string;
  /** The programme's id, as stored. */
  offer_id: unknown;
  cashback_rate: number;
  logo_url?: string | null;
  source: ShopLinkSource;
  xtra_valid_from?: Date | null;
  xtra_valid_until?: Date | null;
  enabled: boolean;
  createdAt?: Date;
  updatedAt?: Date;
}>;

/**
 * The markets and marketplace a read covers. Each criterion that is given
 * narrows the shops; at most one of `country` and `countries` is given.
 */
export type ShopLinkScope = Readonly<{
  /** Only the shops on this marketplace. */
  marketplace?: ShopMarketplace;
  /** Only the shops of this market. */
  country?: string;
  /** Only the shops of one of these markets. An empty list matches none. */
  countries?: readonly string[];
}>;

/**
 * Which shops a page or its count reads: the scope, then the two criteria
 * below. The store applies them in this order, the order the service built
 * its filter in before the move.
 */
export type ShopLinkCriteria = ShopLinkScope &
  Readonly<{
    /** Only the shops switched on (true) or off (false). */
    enabled?: boolean;
    /** Only the shops whose name holds this text, in any case, as a literal. */
    nameContains?: string;
  }>;

/** A new shop link: every field it is stored with, in the order given. */
export type NewShopLink = Readonly<{
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  shop_key: string;
  /** The programme's id, as the store holds it. */
  offer_id: unknown;
  cashback_rate: number;
  logo_url: string | null;
  source: ShopLinkSource;
  xtra_valid_from: Date | null;
  xtra_valid_until: Date | null;
  enabled: boolean;
  created_by: string;
  updated_by: string;
}>;

/**
 * The stored fields an edit sets, by name, each to the value given (a
 * programme id as the store holds it), in the order given. A field left out
 * keeps its value.
 */
export type ShopLinkChanges = Readonly<Record<string, unknown>>;

/** What a create answers. */
export type ShopLinkCreated =
  | Readonly<{ outcome: 'created'; row: ShopLinkRow }>
  /** A unique key (the shop's link key) refused the shop: nothing was stored. */
  | Readonly<{ outcome: 'duplicate' }>;

/** What an edit answers. */
export type ShopLinkUpdated =
  | Readonly<{ outcome: 'updated'; row: ShopLinkRow }>
  /** There is no shop with that id: nothing changed. */
  | Readonly<{ outcome: 'missing' }>
  /** A unique key (another shop's link key) refused the edit: nothing changed. */
  | Readonly<{ outcome: 'duplicate' }>;

/** A programme as the shop rules read it: the programme fields, as stored, and its id. */
export type ShopLinkProgrammeRow = ProgrammeForShop &
  Readonly<{
    _id: unknown;
    offer_name_display?: unknown;
    disabled?: unknown;
    status?: unknown;
    partner_availability?: unknown;
  }>;

/**
 * One Shopee shop's orders, as the store counts them: `_id` is the shop
 * number; `orders` its distinct orders and `same_shop_orders` how many of
 * them have a conversion bought in the same shop.
 */
export type ShopOrderCountRow = Readonly<{
  _id: unknown;
  orders?: unknown;
  same_shop_orders?: unknown;
}>;

/** A Commissions Xtra feed row: the fields the import reads, as stored, and its id. */
export type XtraFeedShopRow = Readonly<{
  _id: unknown;
  shopId: number;
  shopName: string;
  shopLink: string;
  shopImage?: string | null;
  cashbackRate: number;
  periodStart?: Date | null;
  periodEnd?: Date | null;
  /** The programme's id, as stored. */
  offerId?: unknown;
}>;

/** A stored shop link the import compares the feed with: the fields it reads, as stored. */
export type XtraExistingShopLinkRow = Readonly<{
  _id: unknown;
  source: string;
  involve_shop_id?: number | null;
  shop_key?: string;
  shop_name: string;
  shop_url: string;
  offer_id: unknown;
  cashback_rate: number;
  logo_url?: string | null;
  xtra_valid_from?: Date | null;
  xtra_valid_until?: Date | null;
  admin_edited_at?: Date | null;
}>;

/** The fields an imported shop link takes from the feed. */
export type XtraShopLinkFields = Readonly<{
  shop_name: string;
  shop_url: string;
  shop_key: string;
  /** The programme's id, as the store holds it. */
  offer_id: unknown;
  cashback_rate: number;
  logo_url: string | null;
  xtra_valid_from: Date | null;
  xtra_valid_until: Date | null;
}>;

/** One import's writes, as the plan the admin approved holds them. */
export type XtraImportWrite = Readonly<{
  /** The market every new link is stored in. */
  country: string;
  /** New links, each with its feed shop number, stored in this order. */
  create: readonly (XtraShopLinkFields &
    Readonly<{ involve_shop_id: number }>)[];
  /** Imported links to change: each link's id, as stored, and the fields to set. */
  update: readonly Readonly<{
    id: unknown;
    set: Partial<XtraShopLinkFields>;
  }>[];
  /** When the import ran: every written link's `imported_at`. */
  importedAt: Date;
  /** The admin's id: `created_by` of a new link and `updated_by` of every written link. */
  by: string;
}>;

/** How many links an import stored, and how many of its changes found their link. */
export type XtraImportWritten = Readonly<{ inserted: number; matched: number }>;

export abstract class ShopLinksPort {
  /**
   * Whether the unique fences on the shop links exist (the link key, and the
   * feed shop number of an imported link) with their exact options. Until
   * they do, two saves of one shop would both land, so the services refuse
   * every write. False when the collection does not exist yet.
   */
  abstract uniqueIndexesReady(): Promise<boolean>;

  /**
   * One page of the shops that match `criteria`: switched-on shops first,
   * then by name, then by id; `skip` rows passed over, at most `limit`
   * answered.
   */
  abstract listShopLinks(
    criteria: ShopLinkCriteria,
    page: Readonly<{ skip: number; limit: number }>,
  ): Promise<ShopLinkRow[]>;

  /** How many shops match `criteria`. */
  abstract countShopLinks(criteria: ShopLinkCriteria): Promise<number>;

  /** How many shops in `scope` are switched on. */
  abstract countEnabledShopLinks(scope: ShopLinkScope): Promise<number>;

  /** The shop with this id (24 hexadecimal characters), or null. */
  abstract findShopLink(id: string): Promise<ShopLinkRow | null>;

  /**
   * Stores a new shop link, stamped with when it was created and last
   * changed, and answers it as stored.
   */
  abstract createShopLink(link: NewShopLink): Promise<ShopLinkCreated>;

  /**
   * Sets `changes` on the shop with this id (its id as the store holds it),
   * stamps when it was last changed, and answers it as it is after the edit.
   */
  abstract updateShopLink(
    id: unknown,
    changes: ShopLinkChanges,
  ): Promise<ShopLinkUpdated>;

  /**
   * Every programme whose merchant domains are stored and are not an empty
   * list (a stored null counts as stored), with the programme fields, in no
   * set order.
   */
  abstract listProgrammesWithMerchantDomains(): Promise<ShopLinkProgrammeRow[]>;

  /** The programme with this id (24 hexadecimal characters), with the programme fields, or null. */
  abstract findProgramme(id: string): Promise<ShopLinkProgrammeRow | null>;

  /**
   * The programmes with these ids (24 hexadecimal characters each), with the
   * programme fields, in no set order. The Shops list and the Xtra import's
   * plan both read their programmes here.
   */
  abstract findProgrammes(
    ids: readonly string[],
  ): Promise<ShopLinkProgrammeRow[]>;

  /**
   * One row per Shopee shop number of `shopIds` that has a conversion at or
   * after `since`, in no set order: its distinct orders (an order is the
   * conversion's `adv_sub1` when that is a non-empty text, else the
   * conversion id) and how many of them have a conversion the partner marks,
   * exactly `true`, as bought in the same shop (`shopOrderCountsPipeline`).
   * The read gives up after 3 seconds and then rejects, as it does when the
   * store fails.
   */
  abstract countShopOrders(
    shopIds: readonly string[],
    since: Date,
  ): Promise<ShopOrderCountRow[]>;

  /**
   * The active Shopee rows of the Commissions Xtra feed whose market is
   * `country` (an ISO-2 code; the feed stores the code or the country's name,
   * in any case), with the fields the import reads, in no set order.
   */
  abstract listActiveXtraShops(country: string): Promise<XtraFeedShopRow[]>;

  /**
   * Every stored Shopee shop link of `country`, with the fields the import
   * compares, in no set order. A link's key is on the country's own site, so
   * these are all the links an imported shop can collide with.
   */
  abstract listShopeeShopLinks(
    country: string,
  ): Promise<XtraExistingShopLinkRow[]>;

  /**
   * Writes one import inside the run, in order, and stops at the first
   * failure: each `create` row as a new Shopee link of `write.country` from
   * the Xtra import, switched off and not edited by an admin; each `update`
   * row's fields set on its link, only while that link is still from the
   * import and not edited by an admin. Every written link gets `importedAt`
   * and `by`. Answers how many links were stored and how many changes found
   * their link; sends nothing, and answers zero and zero, when there is
   * nothing to write. A unique key that refuses a row ends the run with
   * `DuplicateKeyError`.
   */
  abstract importXtraShops(
    write: XtraImportWrite,
    tx: TransactionToken,
  ): Promise<XtraImportWritten>;
}
