import type {
  PushDevicePlatform,
  PushTransport,
  UserLocale,
  WebPushSubscription,
} from '@gogocash/contracts';
import type { Types } from 'mongoose';

/**
 * A member's reachable push devices, as a port of the data-access layer
 * (#6557 measurement). The device service, the dispatcher, the outbox
 * consumer, the receipt reconciler and the preference service reach the
 * collection only through it. `MongoPushDeviceAdapter` is the MongoDB side,
 * and every adapter runs `push-device.port.contract.ts`.
 *
 * The token is the device's identity (one unique row per token, not applied
 * in production yet: the staged migration owns it), so a store without the
 * unique key can hold two rows for one token. The reads do not hide that.
 */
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

/** What an upsert writes: fields to set, and field names to clear. */
export type PushDeviceChange = {
  set: Record<string, unknown>;
  unset: readonly string[];
};

export type PushDeviceUpsert =
  { outcome: 'saved'; row: PushDeviceRow } | { outcome: 'duplicate' };

export abstract class PushDevicePort {
  /** Every device of a member, in no promised order. */
  abstract findByUser(userId: Types.ObjectId): Promise<PushDeviceRow[]>;

  /** One device by id, or null. */
  abstract findById(id: Types.ObjectId): Promise<PushDeviceRow | null>;

  /** Whether the member holds at least one device. */
  abstract hasAnyFor(userId: Types.ObjectId): Promise<boolean>;

  /**
   * Upserts on the token alone: creates the row, or updates the existing
   * row and takes it from its previous member. `'duplicate'` when the unique
   * token key refused a concurrent create: by then the row exists, and the
   * caller applies `updateByToken`. Any other failure throws.
   */
  abstract upsertByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceUpsert>;

  /** Updates the existing row of a token and returns it; null when there is none. Never creates. */
  abstract updateByToken(
    token: string,
    change: PushDeviceChange,
  ): Promise<PushDeviceRow | null>;

  /** Deletes the row that has this token AND this member. True when one was deleted. */
  abstract deleteByTokenAndUser(
    token: string,
    userId: Types.ObjectId,
  ): Promise<boolean>;

  /** Deletes one device by id. Nothing happens when it is already gone. */
  abstract deleteById(id: Types.ObjectId): Promise<void>;

  /** Deletes these devices by id. */
  abstract deleteByIds(ids: readonly Types.ObjectId[]): Promise<void>;

  /**
   * Stamps `endpoint_refused_at` on the web devices among `ids` that have no
   * stamp yet. Answers how many rows it changed.
   */
  abstract markEndpointsRefused(
    ids: readonly Types.ObjectId[],
    at: Date,
  ): Promise<number>;
}
