import type {
  CapCurrencyPlan,
  HeldCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import type {
  CatalogueActivityWriter,
  CatalogueActor,
} from 'src/affiliate/catalogue-visibility';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

/**
 * AccessTrade's port of the data-access layer (#6398 Part 4). The catalogue
 * sync, the ended-programme sweep and the tracking-link store go through it.
 * `MongoAccesstradeAdapter` is the MongoDB side, and every adapter runs the
 * shared contract in `accesstrade.port.contract.ts`.
 *
 * The AccessTrade HTTP calls stay in `AccesstradeService`. They are not port
 * methods and they never run inside a store transaction.
 *
 * Every date is made by the service and passed in; no method reads the clock.
 * A read or write that fails throws, including the two Manual-fee reads (the
 * service never swallowed them), except `manualFeePercent`, which fails closed
 * as it does today. The sweep takes a non-empty id list.
 */

/** The managed sync update the service already builds. Availability lives only in `$setOnInsert`. */
export type AccesstradeSyncUpdate = {
  $set: Record<string, unknown>;
  $setOnInsert: Record<string, unknown>;
};

/** A plain offer row of the named fields. `_id` is a string, never a bson value. */
export type AccesstradeOfferRow = Record<string, unknown> & { _id: string };

/** The deeplink identity the reuse, the mint and the cached read share. `userId` is a member id. */
export type AccesstradeDeeplinkIdentity = {
  userId: string;
  offerId: number;
  merchantId: number;
  destinationHash: string;
};

/** A stored tracking link. `destinationUrl` is absent on an old quicklink row. */
export type AccesstradeCachedLink = {
  id: string;
  deeplink: string;
  destinationUrl?: string;
};

/** What a mint stores. */
export type AccesstradeDeeplinkInsert = AccesstradeDeeplinkIdentity & {
  deeplink: string;
  destinationUrl: string;
};

/** Result of inserting a tracking link for a member/offer/destination identity. */
export type AccesstradeDeeplinkInsertResult =
  { result: 'stored'; deeplink: string } | { result: 'duplicate' };

export abstract class AccesstradePort {
  /**
   * Fee Structure's system percent while the manual-fee switch is on, or
   * undefined when the switch is off, the model is absent, or the read
   * fails. Never throws.
   */
  abstract manualFeePercent(): Promise<number | undefined>;

  /**
   * The Manual-fee accesstrade programme with this `offer_id`, as the named
   * fields, or null. A programme in any other fee mode, and an offer of
   * another network with the same `offer_id`, is null. Throws when the store
   * cannot be read.
   */
  abstract readManualFeeBefore(
    offerId: number,
    select: string,
  ): Promise<AccesstradeOfferRow | null>;

  /**
   * The accesstrade programme with this `offer_id`, as the named fields, or
   * null. An offer of another network with the same `offer_id` is not this
   * programme. Throws when the store cannot be read.
   */
  abstract readOfferForSync(
    offerId: number,
    select: string,
  ): Promise<AccesstradeOfferRow | null>;

  /**
   * Update the accesstrade programme with this `offer_id`, and insert it
   * only when `insert` is true. `inserted` is true only when the store
   * created the row. Throws when the write fails, and then the row is
   * unchanged.
   */
  abstract upsertProgramme(
    offerId: number,
    update: AccesstradeSyncUpdate,
    insert: boolean,
  ): Promise<{ inserted: boolean }>;

  /**
   * The currency guard's compare-and-set for one programme. `before` null
   * writes nothing and answers `{}`. Returns the currency patch the
   * commercial history should see (`{}` when the caps kept the stored
   * currency). Pushes each new hold onto `held`. Throws when the write
   * fails, before any field changes.
   */
  abstract settleHeldCurrency(
    plan: CapCurrencyPlan,
    before: Record<string, unknown> | null,
    held: HeldCapCurrency[],
  ): Promise<Record<string, unknown>>;

  /**
   * The ops report for currencies this run held. An empty `held` list
   * writes nothing. The source is accesstrade.
   */
  abstract reportHeldCurrencies(
    activity: CatalogueActivityWriter | undefined,
    alerts: OpsAlertService | undefined,
    input: {
      actor: CatalogueActor;
      held: readonly HeldCapCurrency[];
      now: Date;
    },
  ): Promise<void>;

  /**
   * Up to `limit` customer-live accesstrade rows, not opted out of the
   * auto-hide, whose `offer_id` is not in `feedIds`. Each row carries the
   * `offer_id` only, and the row count is what the service logs as checked.
   * No order is promised. Throws when the store cannot be read.
   */
  abstract readEndedCandidates(
    feedIds: readonly number[],
    limit: number,
  ): Promise<Array<{ offer_id?: number }>>;

  /**
   * Hide the accesstrade programmes with these `offer_id`s that are not
   * opted out of the auto-hide. Three writes: live rows, the other
   * not-yet-hidden rows, then the sync stamp on every matched row. Answers
   * the rows it could hide. Throws when a write fails.
   */
  abstract hideEnded(
    ids: readonly number[],
    patch: Record<string, unknown>,
    actor: CatalogueActor,
    now: Date,
  ): Promise<Array<{ _id: string }>>;

  /**
   * This member's stored accesstrade link, or null when the row is missing
   * or its deeplink is empty. Throws when the store cannot be read, and when
   * `userId` is not an object id, before any query.
   */
  abstract findDeeplink(
    identity: AccesstradeDeeplinkIdentity,
  ): Promise<AccesstradeCachedLink | null>;

  /**
   * Insert one accesstrade tracking link, tapped once at `tappedAt`, and
   * return `{ result: 'stored', deeplink }`. Returns `{ result: 'duplicate' }`
   * when a row for the same identity already exists (`affiliate_destination_identity_unique_v1`),
   * leaving the existing row unchanged. Throws when the write fails or `userId`
   * is not an object id.
   */
  abstract insertDeeplink(
    doc: AccesstradeDeeplinkInsert,
    tappedAt: Date,
  ): Promise<AccesstradeDeeplinkInsertResult>;

  /**
   * Append one tap time on this link only. Throws when the write fails. The
   * service catches that and still returns the link.
   */
  abstract appendTap(id: string, tappedAt: Date): Promise<void>;
}
