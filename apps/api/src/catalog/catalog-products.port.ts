import type { ClientSession, Types } from 'mongoose';

import type { CatalogProduct } from './schemas/catalog-product.schema';

/**
 * The catalog products' port (Neon move, #6464 Parts K2, K3, K4 and K6).
 * `CatalogService` reads the `catalog_products` collection through it for the
 * public product list (`GET /catalog/home`, `GET /catalog/products`), the
 * public product page (`GET /catalog/products/:slug`) and the admin product
 * list (`GET /admin/catalog/products`) (K2), and writes it through it for the
 * product create, update and archive (`POST /admin/catalog/products`,
 * `PUT` and `DELETE /admin/catalog/products/:id`) and for the product that a
 * Brand import approval creates inside its own transaction (K3).
 * `MongoCatalogProductsAdapter` is the MongoDB side, and every adapter runs
 * `catalog-products.port.contract.ts`. The slug check before a product write
 * reads through it too (K4), and so does `CommerceService` for the product a
 * cart line is put for (K6).
 *
 * Rows are plain. A read returns each row as stored, unchecked: a field the
 * stored row lacks is absent (no schema default fills it), and ids stay
 * `ObjectId`. A store failure throws; it is never an empty list or a null.
 */

/** A product as stored, with the fields the schema's timestamps add. */
export type CatalogProductRow = CatalogProduct & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** The public list's question, already validated by the service. */
export type PublishedProductsQuery = {
  /** The instant the schedule is read at. */
  now: Date;
  /** Only products whose `shop_slug` is exactly this; every shop when absent. */
  shopSlug?: string;
  /**
   * Only products whose title contains this text, trimmed, compared without
   * case and read as literal text (no pattern); every title when absent.
   */
  search?: string;
  /** At most this many rows. */
  limit: number;
};

/** The public product page's question, already validated by the service. */
export type PublishedProductQuery = {
  /** The instant the schedule is read at. */
  now: Date;
  /** The product's `slug`, compared exactly. */
  slug: string;
};

/**
 * The cart's product question (#6464 Part K6), already validated by the
 * service: the id is an `ObjectId` the service built from the request.
 */
export type PublishedProductByIdQuery = {
  /** The instant the schedule is read at. */
  now: Date;
  /** The product's `_id`. */
  id: Types.ObjectId;
};

/** The admin list's question, already validated and scoped by the service. */
export type AdminProductsQuery = {
  /** Only products whose `shop_slug` is exactly this; every shop when absent. */
  shopSlug?: string;
  /** As in `PublishedProductsQuery.search`. */
  search?: string;
  /**
   * Only products whose `brand_id` is one of these; every brand when absent.
   * An empty list matches no product.
   */
  brandIds?: readonly Types.ObjectId[];
  /** At most this many rows. */
  limit: number;
};

/**
 * A new product's fields, as the service built them from a validated request:
 * the ids already `ObjectId`, the dates already `Date`.
 */
export type NewCatalogProduct = Readonly<Record<string, unknown>>;

export type InventoryReservationItem = {
  product_id: Types.ObjectId;
  variant_sku: string;
  quantity: number;
};

/** A product update, already validated and merged by the service. */
export type ProductUpdateAtVersion = {
  /** The product's id. */
  id: Types.ObjectId;
  /**
   * The `updatedAt` the caller read the product at. When given, the update
   * lands only while the stored `updatedAt` is still this instant; when
   * absent, it lands whatever the product's version.
   */
  expectedUpdatedAt?: Date;
  /** The fields to set, each to the value given. */
  set: Readonly<Record<string, unknown>>;
};

export abstract class CatalogProductsPort {
  /**
   * The published products whose schedule holds at `now`: a
   * `scheduled_start_at` at or before `now`, or none, and a
   * `scheduled_end_at` at or after `now`, or none. A stored null is neither
   * a bound nor its absence, so it hides the product. The most recently
   * `published_at` first (a product without one after every product with
   * one), then the most recently created; at most `limit` rows.
   */
  abstract listPublished(
    query: PublishedProductsQuery,
  ): Promise<CatalogProductRow[]>;

  /**
   * The product with this slug when it is published and its schedule holds
   * at `now`, by the same rule as `listPublished`; null otherwise.
   */
  abstract findPublishedBySlug(
    query: PublishedProductQuery,
  ): Promise<CatalogProductRow | null>;

  /**
   * The product with this id when it is published and its schedule holds at
   * `now`, by the same rule as `listPublished`; null otherwise (#6464 Part
   * K6, the product a cart line is put for).
   */
  abstract findPublishedById(
    query: PublishedProductByIdQuery,
  ): Promise<CatalogProductRow | null>;

  /**
   * Products of any status and schedule, the most recently updated first; at
   * most `limit` rows.
   */
  abstract listForAdmin(
    query: AdminProductsQuery,
  ): Promise<CatalogProductRow[]>;

  /**
   * Stores a new product. The store applies the product schema to `fields`
   * as a create does: it trims, lower-cases and upper-cases the paths the
   * schema says, fills the schema's defaults (`inventory_quantity`,
   * `reserved_quantity`, `images`, `variants`, `tags`, `status`), adds an
   * `_id`, `createdAt` and `updatedAt` (both the time of the write) and
   * `__v: 0`, and leaves out a field the schema does not have or whose value
   * is `undefined`. Answers the stored product as the create built it, with
   * its keys in that order: the schema's paths, then `_id`, a `variants`
   * that `fields` does not name at all (Mongoose fills that list of
   * subdocuments after the `_id`; one named as `undefined` stays in place),
   * the two timestamps and `__v`. The route answers this row, so the order
   * is part of the response body.
   *
   * With a session, the write belongs to the transaction that session is
   * running, and it is gone if that transaction aborts. With `null`, it
   * commits on its own.
   *
   * A slug that another product already has is refused by the store's unique
   * index: the store's own error reaches the caller unchanged, and nothing is
   * stored. Any other store failure throws.
   */
  abstract create(
    fields: NewCatalogProduct,
    session: ClientSession | null,
  ): Promise<CatalogProductRow>;

  /** The product with this id, as stored; null when there is none. */
  abstract findById(id: Types.ObjectId): Promise<CatalogProductRow | null>;

  /**
   * Sets `update.set` on the product with this id and moves its `updatedAt`
   * to the time of the write, in one write. With `expectedUpdatedAt`, the
   * write lands only while the stored `updatedAt` is still exactly that
   * instant, so of two writes made against one version only the first lands.
   * Answers the product as stored after the write, or null when nothing
   * matched: no product has this id, or its `updatedAt` has moved. Both are
   * the same zero rows; the caller reads the row again to tell them apart.
   *
   * The store does not run the schema's validators on the update.
   */
  abstract updateAtVersion(
    update: ProductUpdateAtVersion,
  ): Promise<CatalogProductRow | null>;

  /**
   * Whether a product other than `exceptId`, of any status, has exactly this
   * slug (#6464 Part K4, the check before a product write). The service
   * normalizes the slug first. With a session, the read belongs to the
   * transaction that session is running and sees its uncommitted products;
   * without one, it sees committed products only.
   */
  abstract isSlugTaken(
    slug: string,
    exceptId?: Types.ObjectId,
    session?: ClientSession,
  ): Promise<boolean>;

  /** Atomically reserves stock for one variant or default SKU if available. */
  abstract reserveInventoryItem(
    item: InventoryReservationItem,
  ): Promise<boolean>;

  /** Decrements committed inventory and reserved quantity after payment succeeds. */
  abstract commitReservedInventoryItem(
    item: InventoryReservationItem,
  ): Promise<void>;

  /** Releases reserved quantity without changing inventory quantity. */
  abstract releaseReservedInventoryItem(
    item: InventoryReservationItem,
  ): Promise<void>;

  /** Restores committed inventory quantity after refund of a paid order. */
  abstract restoreCommittedInventoryItem(
    item: InventoryReservationItem,
  ): Promise<void>;
}
