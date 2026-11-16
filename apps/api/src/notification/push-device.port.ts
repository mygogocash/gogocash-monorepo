import type {
  PushDevicePlatform,
  PushTransport,
  UserLocale,
  WebPushSubscription,
} from '@gogocash/contracts';
import type { Types } from 'mongoose';

/**
 * The registered push devices, as a port of the data-access layer (#6400
 * Parts 2 and 5). The preference service asks whether a member has a device
 * and `PushDeviceService` registers and drops devices, both through it.
 * `MongoPushDeviceAdapter` is the MongoDB side, and every adapter runs
 * `push-device.port.contract.ts`.
 *
 * The token is the device's identity: one unique row per token (the partial
 * unique index `uniq_push_device_token`, staged by its own migration).
 *
 * The outbox consumer reads one device by id through it (Part 10). The
 * dispatcher and the receipt reconciler use it too (Part 13). The main
 * notification service still uses the model; its methods join this port in a
 * later Part of #6400.
 */

/** One stored device, as plain data. */
export type PushDeviceRow = {
  _id: Types.ObjectId;
  user_id: Types.ObjectId;
  transport: PushTransport;
  token: string;
  subscription?: WebPushSubscription;
  platform: PushDevicePlatform;
  locale: UserLocale;
  last_seen_at: Date;
  endpoint_refused_at?: Date;
  createdAt?: Date;
  updatedAt?: Date;
};

/** What a registration writes. The adapter sends `set` as it is given. */
export type PushDeviceChange = {
  set: {
    user_id: Types.ObjectId;
    transport: PushTransport;
    platform: PushDevicePlatform;
    locale: UserLocale;
    last_seen_at: Date;
    subscription?: WebPushSubscription;
  };
  /** Clears the stored `subscription` (a token re-registered on the other transport). */
  clearSubscription: boolean;
};

export type PushDeviceUpsert =
  | { outcome: 'saved'; row: PushDeviceRow }
  /** The unique token key refused a concurrent create: the row exists by now. */
  | { outcome: 'duplicate' }
  /** The upsert answered no row. Not seen on a real store; kept as the old code kept it. */
  | { outcome: 'none' };

export abstract class PushDevicePort {
  /**
   * The device with this id as stored, or null when there is none (it never
   * creates). The row is read without the schema's casts or defaults, so a
   * field the document never held is absent. A store failure throws; it is
   * never read as "no device".
   */
  abstract findById(id: Types.ObjectId): Promise<PushDeviceRow | null>;

  /**
   * True when the member has at least one registered device, whatever its
   * transport or state. A store failure throws; it is never read as "none".
   */
  abstract hasAnyFor(userId: Types.ObjectId): Promise<boolean>;

  /**
   * Upserts on the token alone: creates the row, or updates the existing row
   * and takes it from its previous member (one device, one current owner).
   * `'duplicate'` when the unique key refused a concurrent create. Any other
   * failure throws, and a duplicate is never retried here.
   */
  abstract upsertByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceUpsert>;

  /**
   * Updates the existing row of a token, whoever owns it, and returns it.
   * Null when there is none: it never creates. Failures throw.
   */
  abstract updateByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceRow | null>;

  /**
   * Deletes the row that has this token AND this member, so a caller holding
   * a token they no longer own deletes nothing. True when a row was deleted.
   * A store failure throws; it is never read as "nothing deleted".
   */
  abstract deleteByTokenAndUser(
    token: string,
    userId: Types.ObjectId,
  ): Promise<boolean>;

  /**
   * Every device row of the member, plain, in the order the store reaches
   * them (no sort: the caller collapses ties itself). Nothing of another
   * member comes back. The rows are read without the schema's casts or
   * defaults. A store failure throws; it is never read as "no devices".
   */
  abstract listForUser(userId: Types.ObjectId): Promise<PushDeviceRow[]>;

  /**
   * Deletes the one row with this id and nothing else, whoever holds its
   * token now (the filter is the row id alone). True when a row was deleted.
   * An id that is `undefined` or `null` deletes nothing. A store failure
   * throws; it is never read as "nothing deleted".
   */
  abstract deleteById(id: Types.ObjectId): Promise<boolean>;

  /**
   * Deletes exactly the rows with these ids and answers how many went. An
   * empty list, or a missing list (`undefined`, `null`), deletes nothing. A
   * store failure throws.
   */
  abstract deleteByIds(ids: readonly Types.ObjectId[]): Promise<number>;

  /**
   * Sets `endpoint_refused_at` to `at` on the rows with these ids that are
   * `web` rows not yet marked, and answers how many changed. A row that is
   * an `expo` row, or already marked, keeps its stored value. A missing list
   * changes nothing. A store failure throws.
   */
  abstract markEndpointRefused(
    ids: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number>;
}
