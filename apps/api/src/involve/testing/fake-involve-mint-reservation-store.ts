import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';

import {
  InvolveMintReservationPort,
  MINT_RESERVATION_LEASE_MS,
  MINT_RESERVATION_REJECTION_COOLDOWN_MS,
  type MintReservationAcquired,
  type MintReservationHolder,
  type MintReservationIdentity,
  type MintReservationRejection,
  type MintReservationRow,
} from '../involve-mint-reservation.port';
import { AFFILIATE_MINT_RESERVATION_RETENTION_MS } from '../schemas/affiliate-mint-reservation.schema';
import { isTextMemberId } from './mint-reservation-rows';

/**
 * `InvolveMintReservationPort` in memory (#6465 Part 7a): the store CI runs
 * the port's contract on, and a stand-in for the port in the service's own
 * specs once Part 8 moves the service onto it. It speaks no database
 * language: each method is its filter and its update, written out.
 *
 * - The rows are kept by id, in the order they were stored. A row is kept
 *   exactly as written: a field it lacks is no key, and a null is a null.
 * - A member's id is kept as 24 lower-case hex digits, as an id type prints
 *   it, so text in capitals names the same member. Text that is not 24 hex
 *   digits is refused before anything is written.
 * - "Absent" means the row has no such key: a field stored as null is
 *   present. A time bound matches only a stored date, never a missing or
 *   null one. Equality is strict and within one type.
 * - Every call is answered on a later turn of the event loop, and its read
 *   and its write happen in one step. Two calls sent at once therefore both
 *   start before either is answered, and land one after the other, each on
 *   what the other left: one of two first takes is told `'duplicate'`, and
 *   one of two reclaimers wins.
 * - Every answer is a copy, so a caller can never change a stored row.
 * - A seed row may hold a member's id as text (`textMemberId`), as a row
 *   written by hand does. The port answers that id as `null`, never as the
 *   text, so a caller cannot take it for the member it names.
 * - `brokenPort()` answers every call with a store failure.
 */

type Doc = Record<string, unknown>;

const STORE_DOWN = 'the mint reservation store is down';

/** A copy that shares nothing with the original and keeps every date a date. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    ) as T;
  }
  return value;
}

/** A member's id as the store keeps it, or a refusal. */
function memberId(text: string): string {
  if (!/^[0-9a-f]{24}$/i.test(text)) {
    throw new Error(`not a member id: ${JSON.stringify(text)}`);
  }
  return text.toLowerCase();
}

/**
 * A stored row as the port answers it: a member's id kept as text is
 * answered as null, as the MongoDB adapter answers an id that is not an
 * ObjectId.
 */
function answered(row: Doc): MintReservationRow {
  const answer = copy(row);
  if (isTextMemberId(answer.user_id)) answer.user_id = null;
  return answer as MintReservationRow;
}

const shifted = (now: Date, ms: number): Date => new Date(now.getTime() + ms);

const absent = (row: Doc, field: string): boolean => !(field in row);

/** The stored lease ends at or before `bound`. */
const leaseEndsBy = (row: Doc, bound: Date): boolean =>
  row.lease_expires_at instanceof Date &&
  row.lease_expires_at.getTime() <= bound.getTime();

/** The stored lease ends after `bound`. */
const leaseEndsAfter = (row: Doc, bound: Date): boolean =>
  row.lease_expires_at instanceof Date &&
  row.lease_expires_at.getTime() > bound.getTime();

/** The row is fenced by this holder's owner and attempt. */
const heldBy = (row: Doc, holder: MintReservationHolder): boolean =>
  row.owner_token === holder.ownerToken &&
  row.attempt_token === holder.attemptToken;

const isDurable = (row: Doc): boolean =>
  row.status === 'provider_succeeded' || row.status === 'committed';

/** A row with these fields removed: a field it lacks stays lacking. */
function unset(row: Doc, ...fields: string[]): Doc {
  const after = { ...row };
  for (const field of fields) delete after[field];
  return after;
}

/** The fields every take writes: the holder, a fresh lease and retention. */
const taken = (holder: MintReservationHolder, now: Date): Doc => ({
  owner_token: holder.ownerToken,
  attempt_token: holder.attemptToken,
  lease_expires_at: shifted(now, MINT_RESERVATION_LEASE_MS),
  expires_at: shifted(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
  updated_at: now,
});

/** The fields a commit writes. */
const commitFields = (now: Date): Doc => ({
  status: 'committed',
  committed_at: now,
  updated_at: now,
  expires_at: shifted(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
});

class FakeInvolveMintReservationPort extends InvolveMintReservationPort {
  constructor(
    private readonly rows: Map<string, Doc>,
    private readonly broken: boolean,
  ) {
    super();
  }

  /** One command: answered on a later turn, its step run whole. */
  private async command<T>(step: () => T): Promise<T> {
    await Promise.resolve();
    if (this.broken) throw new Error(STORE_DOWN);
    return step();
  }

  /** The row with this id, when it matches the rest of the filter. */
  private find(id: string, matches: (row: Doc) => boolean): Doc | undefined {
    const found = this.rows.get(id);
    return found && matches(found) ? found : undefined;
  }

  /** Writes `change` over the matching row; answers the row after, or null. */
  private async modify(
    id: string,
    matches: (row: Doc) => boolean,
    change: (row: Doc) => Doc,
  ): Promise<MintReservationRow | null> {
    return this.command(() => {
      const found = this.find(id, matches);
      if (!found) return null;
      const after = copy(change(found));
      this.rows.set(String(found._id), after);
      return answered(after);
    });
  }

  /** Writes `change` over the matching row; answers whether one matched. */
  private async update(
    id: string,
    matches: (row: Doc) => boolean,
    change: (row: Doc) => Doc,
  ): Promise<boolean> {
    return (await this.modify(id, matches, change)) !== null;
  }

  async acquire(
    id: string,
    identity: MintReservationIdentity,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationAcquired> {
    const row: Doc = {
      _id: id,
      source: identity.source,
      user_id: memberId(identity.userId),
      offer_id: identity.offerId,
      merchant_id: identity.merchantId,
      destination_hash: identity.destinationHash,
      destination_url: identity.destinationUrl,
      status: 'reserved',
      owner_token: holder.ownerToken,
      attempt_token: holder.attemptToken,
      lease_expires_at: shifted(now, MINT_RESERVATION_LEASE_MS),
      expires_at: shifted(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
      created_at: now,
      updated_at: now,
    };
    return this.command((): MintReservationAcquired => {
      if (this.rows.has(id)) return { outcome: 'duplicate' };
      this.rows.set(id, copy(row));
      return { outcome: 'inserted', row: answered(row) };
    });
  }

  async findById(id: string): Promise<MintReservationRow | null> {
    return this.command(() => {
      const found = this.find(id, () => true);
      return found ? answered(found) : null;
    });
  }

  async reclaimExpiredUnstarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    return this.modify(
      id,
      (row) =>
        row.status === 'reserved' &&
        leaseEndsBy(row, now) &&
        absent(row, 'provider_started_at'),
      (row) => ({ ...row, ...taken(holder, now) }),
    );
  }

  async reclaimPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    return this.modify(
      id,
      (row) =>
        row.status === 'pre_mint_failed' && absent(row, 'provider_started_at'),
      (row) =>
        unset(
          { ...row, status: 'reserved', ...taken(holder, now) },
          'pre_mint_failed_at',
          'failure_code',
        ),
    );
  }

  async reclaimProviderRejected(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    return this.modify(
      id,
      (row) => row.status === 'provider_rejected' && leaseEndsBy(row, now),
      (row) =>
        unset(
          { ...row, status: 'reserved', ...taken(holder, now) },
          'provider_started_at',
          'provider_rejected_at',
          'provider_status_code',
          'failure_code',
        ),
    );
  }

  async reclaimExpiredUncertainProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const stuckCutoff = shifted(now, -STUCK_RESERVATION_GRACE_MS);
    return this.modify(
      id,
      (row) =>
        row.status === 'provider_started' &&
        leaseEndsBy(row, stuckCutoff) &&
        absent(row, 'tracked_deeplink') &&
        absent(row, 'provider_status_code'),
      (row) =>
        unset(
          { ...row, status: 'reserved', ...taken(holder, now) },
          'provider_started_at',
          'ops_alerted_at',
        ),
    );
  }

  async markPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean> {
    return this.update(
      id,
      (row) =>
        row.status === 'reserved' &&
        heldBy(row, holder) &&
        absent(row, 'provider_started_at'),
      (row) => ({
        ...row,
        status: 'pre_mint_failed',
        pre_mint_failed_at: now,
        failure_code: 'upstream_auth_failed',
        expires_at: shifted(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
        updated_at: now,
      }),
    );
  }

  async markProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean> {
    return this.update(
      id,
      (row) =>
        row.status === 'reserved' &&
        heldBy(row, holder) &&
        leaseEndsAfter(row, now) &&
        absent(row, 'provider_started_at'),
      (row) =>
        unset(
          {
            ...row,
            status: 'provider_started',
            provider_started_at: now,
            lease_expires_at: shifted(now, MINT_RESERVATION_LEASE_MS),
            updated_at: now,
          },
          'expires_at',
        ),
    );
  }

  async markProviderRejected(
    id: string,
    holder: MintReservationHolder,
    rejection: MintReservationRejection,
    now: Date,
  ): Promise<boolean> {
    return this.update(
      id,
      (row) => row.status === 'provider_started' && heldBy(row, holder),
      (row) => ({
        ...row,
        status: 'provider_rejected',
        provider_rejected_at: now,
        provider_status_code: rejection.statusCode,
        failure_code: rejection.failureCode,
        lease_expires_at: shifted(now, MINT_RESERVATION_REJECTION_COOLDOWN_MS),
        expires_at: shifted(now, AFFILIATE_MINT_RESERVATION_RETENTION_MS),
        updated_at: now,
      }),
    );
  }

  async persistProviderResult(
    id: string,
    holder: MintReservationHolder,
    trackedDeeplink: string,
    now: Date,
  ): Promise<MintReservationRow | null> {
    return this.modify(
      id,
      (row) =>
        row.status === 'provider_started' &&
        heldBy(row, holder) &&
        leaseEndsAfter(row, now),
      (row) =>
        unset(
          {
            ...row,
            status: 'provider_succeeded',
            tracked_deeplink: trackedDeeplink,
            provider_succeeded_at: now,
            updated_at: now,
          },
          'expires_at',
        ),
    );
  }

  async findDurableResult(
    id: string,
    trackedDeeplink: string,
    fence: MintReservationHolder | null,
  ): Promise<MintReservationRow | null> {
    return this.command(() => {
      const found = this.find(
        id,
        (row) =>
          isDurable(row) &&
          row.tracked_deeplink === trackedDeeplink &&
          (fence === null || heldBy(row, fence)),
      );
      return found ? answered(found) : null;
    });
  }

  async markReservationCommitted(
    id: string,
    trackedDeeplink: string,
    now: Date,
  ): Promise<boolean> {
    return this.update(
      id,
      (row) => isDurable(row) && row.tracked_deeplink === trackedDeeplink,
      (row) => ({ ...row, ...commitFields(now) }),
    );
  }

  async reconcileProviderSucceededFromCache(
    id: string,
    identity: MintReservationIdentity,
    trackedDeeplink: string,
    now: Date,
  ): Promise<void> {
    const userId = memberId(identity.userId);
    await this.update(
      id,
      (row) =>
        row.status === 'provider_succeeded' &&
        row.source === identity.source &&
        row.user_id === userId &&
        row.offer_id === identity.offerId &&
        row.merchant_id === identity.merchantId &&
        row.destination_hash === identity.destinationHash &&
        row.destination_url === identity.destinationUrl &&
        row.tracked_deeplink === trackedDeeplink,
      (row) => ({ ...row, ...commitFields(now) }),
    );
  }
}

export class FakeInvolveMintReservationStore {
  private readonly rows = new Map<string, Doc>();

  /** Empties the store. */
  reset(): void {
    this.rows.clear();
  }

  /**
   * Stores rows as given, outside the port, in this order. A member's id is
   * kept as the store keeps one; a null stays null. A second row with a
   * stored id is refused, as a unique id is.
   */
  seed(rows: readonly Doc[]): void {
    for (const given of rows) {
      const id = String(given._id);
      if (this.rows.has(id)) throw new Error(`duplicate id ${id}`);
      const stored = copy(given);
      if (typeof stored.user_id === 'string') {
        stored.user_id = memberId(stored.user_id);
      }
      this.rows.set(id, stored);
    }
  }

  /**
   * Every stored row, copied, in the order of `_id`; a member's id kept as
   * text reads as that text.
   */
  stored(): Doc[] {
    return [...this.rows.values()]
      .map((stored) => {
        const read = copy(stored);
        if (isTextMemberId(read.user_id))
          read.user_id = read.user_id.storedAsText;
        return read;
      })
      .sort((a, b) => (String(a._id) < String(b._id) ? -1 : 1));
  }

  port(): InvolveMintReservationPort {
    return new FakeInvolveMintReservationPort(this.rows, false);
  }

  /** A port whose every call fails, as a store that is down. */
  brokenPort(): InvolveMintReservationPort {
    return new FakeInvolveMintReservationPort(this.rows, true);
  }
}
