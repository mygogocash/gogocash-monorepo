import type {
  CapCurrencyPlan,
  HeldCapCurrency,
} from 'src/affiliate/cap-currency-guard';
import type {
  CatalogueActivityWriter,
  CatalogueActor,
  FeedVerdict,
} from 'src/affiliate/catalogue-visibility';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

/**
 * Optimise's port of the data-access layer (#6397 Part 3). The catalogue
 * sync and the tracking-link store go through it. `MongoOptimiseAdapter`
 * is the MongoDB side, and every adapter runs the shared contract in
 * `optimise.port.contract.ts`.
 *
 * The Optimise HTTP calls stay in `OptimiseService`. They are not port
 * methods and they never run inside a store transaction.
 *
 * A campaign upsert keeps a hidden programme hidden: `partner_availability`
 * is inserted only with a new row. The fee percent and the feed baseline
 * fail closed the way they do today (a missing model or a failed read is a
 * defined result, not a throw). A failed tap write throws from the port;
 * the service still logs it and does not fail the click-out. Hide is three
 * writes. The caller does not pass an empty id list. This port promises no
 * row cap.
 */

/** The managed sync update the service already builds. Availability lives only in `$setOnInsert`. */
export type OptimiseSyncUpdate = {
  $set: Record<string, unknown>;
  $setOnInsert: Record<string, unknown>;
};

/** A plain offer row. `_id` is a string, never a bson value. */
export type OptimiseOfferRow = Record<string, unknown> & { _id: string };

/** The short-list baseline the sync already reads. */
export type OptimiseFeedBaseline = {
  count: number | null;
  unavailable: boolean;
};

/** One programme a hide changed. The same keys the audit trail reads, with a string id. */
export type OptimiseHideRow = {
  _id: string;
  offer_id?: number;
  source: string | null;
  brand_id: string | null;
  name: string;
  live: boolean;
};

/** The deeplink identity `createTrackingLink` reuses. `userId` is a member id. */
export type OptimiseDeeplinkIdentity = {
  userId: string;
  offerId: number;
  merchantId: number;
  destinationHash: string;
};

/** A cached tracking link. `id` is the stored row id. */
export type OptimiseCachedLink = {
  id: string;
  deeplink: string;
};

/** What a mint stores. An empty `destinationUrl` is omitted, as today. */
export type OptimiseDeeplinkInsert = OptimiseDeeplinkIdentity & {
  deeplink: string;
  destinationUrl?: string;
};

export abstract class OptimisePort {
  /**
   * Fee Structure's system percent while the manual-fee switch is on, or
   * undefined when the switch is off, the model is absent, or the read
   * fails. Never throws.
   */
  abstract manualFeePercent(): Promise<number | undefined>;

  /**
   * The optimise offer with this `offer_id`, or null. A plain row of the
   * named fields, with a string `_id`. An involve row with the same
   * `offer_id` is not this offer. Throws when the store cannot be read.
   */
  abstract readOfferForSync(
    offerId: number,
    select: string,
  ): Promise<OptimiseOfferRow | null>;

  /**
   * Upsert the optimise offer with this `offer_id`. `inserted` is true only
   * when the store created the row. A hidden row stays hidden. Throws when
   * the write fails, and then the row is unchanged.
   */
  abstract upsertCampaign(
    offerId: number,
    update: OptimiseSyncUpdate,
  ): Promise<{ inserted: boolean }>;

  /**
   * The currency guard's compare-and-set for this one offer. Returns the
   * currency patch the commercial history should see (`{}` when the caps
   * kept the stored currency). Pushes each new hold onto `held`. Throws
   * when the write fails, before any field changes.
   */
  abstract settleHeldCurrency(
    plan: CapCurrencyPlan,
    before: Record<string, unknown>,
    held: HeldCapCurrency[],
  ): Promise<Record<string, unknown>>;

  /**
   * The ops report for currencies this run held. An empty `held` list
   * writes nothing. The source is optimise.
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
   * The optimise short-list baseline. `unavailable` when the model is
   * absent or the read fails. Never throws.
   */
  abstract readFeedBaseline(): Promise<OptimiseFeedBaseline>;

  /**
   * Record this run on the optimise baseline only. A refused
   * `baseline_unavailable` verdict writes nothing. A failed write is
   * logged and swallowed. Never throws.
   */
  abstract recordFeedVerdict(verdict: FeedVerdict, now: Date): Promise<void>;

  /**
   * Hide optimise programmes whose `offer_id` is not in `ids`. Three writes:
   * live rows, the other not-yet-hidden rows, then the sync stamp on every
   * matched row. An empty `ids` list is not a call this port accepts. Throws
   * when a write fails. Actor id is stored at 128 characters and the label
   * at 320.
   */
  abstract hideMissing(
    ids: readonly number[],
    patch: Record<string, unknown>,
    actor: CatalogueActor,
    now: Date,
  ): Promise<OptimiseHideRow[]>;

  /**
   * This member's cached optimise link, or null when the row is missing or
   * its deeplink is empty. Throws when the store cannot be read, and when
   * `userId` is not an object id, before any query.
   */
  abstract findDeeplink(
    identity: OptimiseDeeplinkIdentity,
  ): Promise<OptimiseCachedLink | null>;

  /**
   * Insert one optimise tracking link and return its deeplink. Throws when
   * the write fails or `userId` is not an object id, and then nothing is
   * stored.
   */
  abstract insertDeeplink(
    doc: OptimiseDeeplinkInsert,
  ): Promise<{ deeplink: string }>;

  /**
   * Append one tap time on this link only. Throws when the write fails.
   * The service catches that and still returns the link.
   */
  abstract appendTap(id: string): Promise<void>;
}
