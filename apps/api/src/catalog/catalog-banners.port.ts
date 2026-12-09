import type { Types } from 'mongoose';

import type {
  CatalogBanner,
  CatalogBannerPlacement,
} from './schemas/catalog-banner.schema';

/**
 * The catalog banners' port (Neon move, #6464 Part K1). `CatalogService`
 * reads and writes the `catalog_banners` collection only through it: the
 * public banner list (`GET /catalog/home`, `GET /catalog/banners`), the admin
 * list and the admin create, update and archive
 * (`/admin/catalog/banners`). `MongoCatalogBannersAdapter` is the MongoDB
 * side, and every adapter runs `catalog-banners.port.contract.ts`.
 *
 * Rows are plain. A read returns each row as stored, unchecked: a field the
 * stored row lacks is absent (no schema default fills it), and ids stay
 * `ObjectId`. A store failure throws; it is never an empty list or a null.
 */

/** A banner as stored, with the fields the schema's timestamps add. */
export type CatalogBannerRow = CatalogBanner & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/**
 * A banner to create: the admin's fields with the schedule already dates.
 * An undefined field is not stored.
 */
export type NewCatalogBanner = Pick<
  CatalogBanner,
  'title' | 'image_url' | 'placement'
> &
  Partial<CatalogBanner>;

/**
 * Fields to set on a stored banner, by `CatalogBanner` field name. An
 * undefined value is not written.
 */
export type CatalogBannerChanges = Readonly<Record<string, unknown>>;

/** The public list's question, already validated by the service. */
export type PublishedBannersQuery = {
  /** The instant the schedule is read at. */
  now: Date;
  /** Only this placement; every placement when absent. */
  placement?: CatalogBannerPlacement;
  /** Only banners for this locale or for `all`; every locale when absent. */
  locale?: string;
  /** At most this many rows. */
  limit: number;
};

/** The admin list's question, already validated by the service. */
export type AdminBannersQuery = {
  /** Only this placement; every placement when absent. */
  placement?: CatalogBannerPlacement;
  /** At most this many rows. */
  limit: number;
};

export abstract class CatalogBannersPort {
  /**
   * The published banners whose schedule holds at `now`: a start at or
   * before `now`, or none, and an end at or after `now`, or none. Highest
   * `priority` first, then the most recently created; at most `limit` rows.
   */
  abstract listPublished(
    query: PublishedBannersQuery,
  ): Promise<CatalogBannerRow[]>;

  /**
   * Banners of any status and schedule, the most recently updated first; at
   * most `limit` rows.
   */
  abstract listForAdmin(query: AdminBannersQuery): Promise<CatalogBannerRow[]>;

  /**
   * Stores a new banner and answers it as stored. The schema's rules apply:
   * its defaults for the fields left out, trimmed text, and its required,
   * enum, length and minimum checks. A banner that breaks one is refused
   * with a throw, and nothing is stored. The new row gets an id and equal
   * `createdAt` and `updatedAt`.
   */
  abstract create(banner: NewCatalogBanner): Promise<CatalogBannerRow>;

  /**
   * Sets `changes` on the banner with this id, and `updatedAt`, and answers
   * the row after the write as stored; null when no banner has the id, and
   * then nothing is stored. Other banners are untouched.
   */
  abstract update(
    id: Types.ObjectId,
    changes: CatalogBannerChanges,
  ): Promise<CatalogBannerRow | null>;
}
