import type { Types } from 'mongoose';

import type { CatalogProduct } from './schemas/catalog-product.schema';

/**
 * The catalog products' read port (Neon move, #6464 Part K2). `CatalogService`
 * reads the `catalog_products` collection through it for the public product
 * list (`GET /catalog/home`, `GET /catalog/products`), the public product
 * page (`GET /catalog/products/:slug`) and the admin product list
 * (`GET /admin/catalog/products`). `MongoCatalogProductsAdapter` is the
 * MongoDB side, and every adapter runs `catalog-products.port.contract.ts`.
 * The product writes (create and update) still use the model in the service
 * until Part K3 moves them.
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
   * Products of any status and schedule, the most recently updated first; at
   * most `limit` rows.
   */
  abstract listForAdmin(
    query: AdminProductsQuery,
  ): Promise<CatalogProductRow[]>;
}
