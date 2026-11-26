import type { GoGoPassEnrollmentPermitStatus } from './schemas/gogopass-enrollment-permit.schema';

/**
 * CustomerEntitlementPort: the data-access port of
 * `CustomerEntitlementService` (#6404 Part 6), the GoGoPass entitlement:
 * the pilot slots, the member's RevenueCat app user id and the paid
 * membership. The service reads and writes the store only through it, and
 * `MongoCustomerEntitlementAdapter` is the MongoDB side; every adapter runs
 * `customer-entitlement.port.contract.ts`.
 *
 * Each method is one of the 29 store calls the service sent before the move,
 * call for call; a method that several call sites share sends exactly the
 * query each of them sent. Members, memberships, tiers and quests belong to
 * other modules; the service reads and writes them here as it did before the
 * move (#6402 question 2, option A). Every decision on what was read (who is
 * eligible, which slot to try next, what a snapshot projects, the 409s and
 * 503s) stays in the service, and so does every call to RevenueCat: no
 * method here calls a provider.
 *
 * Ids cross the port as text: an id the store keeps as an ObjectId is
 * answered as its 24 lower-case hex characters, wherever it is in a row
 * (a membership period's tier id too), and every other stored value is
 * answered exactly as stored, absent when not stored and null when stored as
 * null. An id the service hands in is 24 hex characters in either case,
 * except the member id `findBillingMember` takes, which is any text a request
 * carried.
 *
 * A write that a unique index refuses answers `{ outcome: 'duplicate' }` and
 * changes nothing; only the three writes that the service caught a
 * duplicate on can answer it. No method logs. No method answers null, false,
 * zero, an empty list or `'duplicate'` for a store that is down: any other
 * failure rejects with the store's own error, unchanged.
 */

/** A write that one of the store's unique indexes may refuse. */
export type EntitlementWrite<Row> =
  { outcome: 'written'; row: Row | null } | { outcome: 'duplicate' };

/**
 * A member, with only the fields the read selects: always `_id` (as text);
 * `revenuecat_app_user_id`, `disabled`, `deletion_requested_at` and
 * `anonymized_at` as stored, absent when not stored or not selected.
 */
export type EntitlementMember = {
  _id: string;
  revenuecat_app_user_id?: unknown;
  disabled?: unknown;
  deletion_requested_at?: unknown;
  anonymized_at?: unknown;
};

/** A membership tier: only whether it is active, as stored. */
export type EntitlementTier = { is_active?: unknown };

/** One period of a membership's provider history, its tier id as text. */
export type EntitlementPeriod = {
  start_date: Date;
  end_date: Date;
  tier_id: string;
  entitlement_id: string;
  product_id: string;
  environment: 'production' | 'sandbox';
};

/** A membership row, every stored field, ObjectIds as text. */
export type EntitlementMembership = {
  _id?: string;
  user_id?: string;
  tier_id?: string;
  tier_assignment_started_at?: Date;
  status?: string;
  start_date?: Date;
  end_date?: Date;
  cancelled_at?: Date | null;
  cancellation_reason?: string | null;
  source?: string;
  provider_app_user_id?: string;
  provider_entitlement_id?: string;
  provider_product_id?: string;
  provider_store?: string;
  provider_management_url?: string;
  provider_environment?: 'production' | 'sandbox';
  provider_status?: string;
  will_renew?: boolean;
  original_purchase_at?: Date;
  last_verified_at?: Date;
  provider_observed_at?: Date;
  benefits_terminated_at?: Date;
  provider_entitlement_periods?: EntitlementPeriod[];
  provider_snapshot_sha256?: string;
  createdAt?: Date;
  updatedAt?: Date;
};

/** A pilot enrollment permit, every stored field, ObjectIds as text. */
export type EntitlementPermit = {
  _id?: string;
  slot?: number;
  status: GoGoPassEnrollmentPermitStatus;
  user_id?: string;
  app_user_id?: string;
  reserved_until?: Date;
  reservation_attempt_id?: string;
  activated_at?: Date;
  purchase_started_at?: Date;
  provider_inactive_observations?: number;
  last_provider_inactive_at?: Date | null;
  last_provider_status?: string;
  reconciliation_history?: Array<Record<string, unknown>>;
  createdAt?: Date;
  updatedAt?: Date;
};

/**
 * Whose membership a projection write may change: the member's RevenueCat
 * membership whose benefits have not ended, and only when the stored
 * observation is not newer than `observedAt` (or there is none).
 */
export type MembershipProjectionFence = {
  userId: string;
  observedAt: Date;
};

/** The fields an expiry writes, in the order the service builds them. */
export type MembershipExpiryFields = {
  end_date: Date;
  last_verified_at: Date;
  provider_entitlement_periods: EntitlementPeriod[];
  provider_management_url?: string;
  provider_status: string;
  provider_observed_at: Date;
  status: 'expired';
  will_renew: false;
};

/** The fields a purchase projection writes, in the order the service builds them. */
export type MembershipPurchaseFields = {
  source: 'revenuecat';
  user_id: string;
  tier_id: string;
  tier_assignment_started_at: Date;
  status: string;
  start_date: Date;
  end_date: Date;
  cancelled_at: null;
  cancellation_reason: null;
  provider_app_user_id: string;
  provider_entitlement_id: string;
  provider_product_id: string;
  provider_store: string;
  provider_management_url: string | undefined;
  provider_environment: 'production' | 'sandbox';
  provider_status: string;
  provider_observed_at: Date;
  will_renew: boolean | undefined;
  original_purchase_at: Date;
  last_verified_at: Date;
  provider_entitlement_periods: EntitlementPeriod[];
  provider_snapshot_sha256: string;
};

/** A member's permit by both of its identities. */
export type PermitIdentity = {
  userId: string;
  /** The app user id as text, as the service built it. */
  appUserId: string;
};

/** One pilot slot to reserve for one member. */
export type SlotReservation = PermitIdentity & {
  slot: number;
  attemptId: string;
  reservedUntil: Date;
  /** A reservation that ends at or before `now` has ended. */
  now: Date;
};

/** A member's started purchase whose provider answers say it lapsed. */
export type InactiveLookRelease = PermitIdentity & {
  /** Only a permit last looked at, at or before this instant. */
  observationCutoff: Date;
  /** Only a permit with at least this many recorded inactive looks. */
  minInactiveObservations: number;
  /** Only a purchase started at or before this instant. */
  startedAtOrBefore: Date;
  /** The entry appended to the permit's reconciliation history. */
  history: Record<string, unknown>;
};

/** One provider answer that a member's started purchase is inactive. */
export type InactiveLook = PermitIdentity & {
  /** Only a permit with no last look, or one at or before this instant. */
  observationCutoff: Date;
  now: Date;
  providerStatus: string;
};

export abstract class CustomerEntitlementPort {
  // Members (`users`).

  /**
   * The member whose id is `userId`, with `_id`, `revenuecat_app_user_id`,
   * `disabled`, `deletion_requested_at` and `anonymized_at`; null when no
   * member has the id. Text that is not an id the store can hold answers
   * null without asking the store. Eligibility is the service's decision.
   */
  abstract findBillingMember(userId: string): Promise<EntitlementMember | null>;

  /**
   * Gives `candidate` to the member as its RevenueCat app user id, only when
   * the member is not erased, not pending deletion, not disabled, and has no
   * id (no field, null, or empty text). Answers the member's `_id` and
   * `revenuecat_app_user_id` after the write, or a null row when nothing
   * matched; `'duplicate'` when another member already holds `candidate`.
   */
  abstract claimAppUserId(
    userId: string,
    candidate: string,
  ): Promise<EntitlementWrite<EntitlementMember>>;

  /**
   * Every member that is not erased, not pending deletion and not disabled,
   * and whose RevenueCat app user id is one of `appUserIds` (compared as the
   * store keeps that id: trimmed and in lower case), with `_id` and
   * `revenuecat_app_user_id`, in no promised order.
   */
  abstract findEligibleMembersByAppUserIds(
    appUserIds: string[],
  ): Promise<EntitlementMember[]>;

  /**
   * Sets the member's session badge (`membership_tier: 'gogopass'`) when
   * `active`, and removes it otherwise, only while the member is not
   * erased, not pending deletion, not disabled, and still holds
   * `revenueCatAppUserId`: the value the member's row was read with, handed
   * on unconverted, which the store compares as it keeps ids (trimmed and in
   * lower case).
   */
  abstract projectMembershipBadge(
    userId: string,
    revenueCatAppUserId: unknown,
    active: boolean,
  ): Promise<void>;

  // Membership tiers (`membershiptiers`).

  /**
   * The tier whose id is `tierId`, or null: the read of the subscription
   * status and of the purchase checks. Text that is not an id rejects.
   */
  abstract findEnrollmentTier(tierId: string): Promise<EntitlementTier | null>;

  /**
   * The same tier read for a purchase projection, which built the id before
   * the read: text that is not an id rejects before the store is asked.
   */
  abstract findPurchaseTier(tierId: string): Promise<EntitlementTier | null>;

  // Memberships (`memberships`).

  /** The member's membership, any source, or null. */
  abstract findMembership(
    userId: string,
  ): Promise<EntitlementMembership | null>;

  /** The member's membership when its source is `revenuecat`, or null. */
  abstract findRevenueCatMembership(
    userId: string,
  ): Promise<EntitlementMembership | null>;

  /**
   * Writes `fields` over the fenced membership and answers it after the
   * write; null when no membership is inside the fence. Never inserts.
   */
  abstract expireMembership(
    fence: MembershipProjectionFence,
    fields: MembershipExpiryFields,
  ): Promise<EntitlementMembership | null>;

  /**
   * Writes `fields` over the fenced membership, inserting it when the
   * member has none inside the fence, and answers it after the write;
   * `'duplicate'` when the member's one membership is outside the fence (a
   * manual one, one whose benefits ended, or a newer observation), so the
   * insert collides with it.
   */
  abstract writePurchasedMembership(
    fence: MembershipProjectionFence,
    fields: MembershipPurchaseFields,
  ): Promise<EntitlementWrite<EntitlementMembership>>;

  // Pilot enrollment permits (`gogopass_enrollment_permits`).

  /** The member's permit, any status, or null. */
  abstract findPermit(userId: string): Promise<EntitlementPermit | null>;

  /**
   * Reserves `slot` for the member until `reservedUntil` when the slot is
   * available or its reservation ended at or before `now`, inserting the
   * slot when no permit holds it, and clears the slot's earlier purchase
   * marks. Answers the permit after the write. `'duplicate'` when the slot
   * is held (activated, purchase started, or reserved past `now`), or when
   * the member or the app user id already holds another slot.
   */
  abstract reserveSlot(
    reservation: SlotReservation,
  ): Promise<EntitlementWrite<EntitlementPermit>>;

  /**
   * Makes the member's reservation by `attemptId` available again and
   * clears every member mark on it. True when a reservation was released.
   */
  abstract releaseReservation(
    userId: string,
    attemptId: string,
  ): Promise<boolean>;

  /**
   * Marks the member's live reservation by `attemptId` (ending after `now`)
   * as a started purchase at `now`, and answers it; null when there is none.
   */
  abstract startPurchase(
    reservation: PermitIdentity & { attemptId: string; now: Date },
  ): Promise<EntitlementPermit | null>;

  /**
   * The started purchase of `appUserId`, with `_id`, `app_user_id`,
   * `user_id` and `status` only, or null.
   */
  abstract findStartedPurchase(
    appUserId: string,
  ): Promise<EntitlementPermit | null>;

  /**
   * Activates the member's started purchase at `now` from the hourly
   * refresh, when the account no longer holds the app user id.
   */
  abstract activateStartedPurchase(
    identity: PermitIdentity & { now: Date },
  ): Promise<void>;

  /**
   * How many seats are committed at `now`: activated, purchase started, or
   * reserved past `now`.
   */
  abstract countCommittedSeats(now: Date): Promise<number>;

  /** True when the member's permit under both identities is activated. */
  abstract hasActivatedPermit(identity: PermitIdentity): Promise<boolean>;

  /**
   * Activates the member's started purchase under both identities at `now`.
   * True when one was activated; false when there was none.
   */
  abstract activatePermit(
    identity: PermitIdentity & { now: Date },
  ): Promise<boolean>;

  /**
   * Releases the member's started purchase whose inactive looks are due
   * (see `InactiveLookRelease`), appending `history` and keeping the last 20
   * history entries. True when one was released.
   */
  abstract releaseAfterInactiveLooks(
    release: InactiveLookRelease,
  ): Promise<boolean>;

  /**
   * Counts one inactive provider answer on the member's started purchase,
   * at most once per look interval (see `InactiveLook`).
   */
  abstract recordInactiveLook(look: InactiveLook): Promise<void>;

  // Quests (`quests`).

  /**
   * How many quests would conflict with GoGoPass benefits at `now`: not a
   * draft, not closed, ending at or after `now`, and either not on the
   * `task_v2` reward model, provisionally scored (`live` or `frozen`), or
   * holding an enabled `brand_purchase` task that awards points or extra
   * points.
   */
  abstract countIncompatibleQuests(now: Date): Promise<number>;
}
