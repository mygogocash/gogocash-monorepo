import type { Types } from 'mongoose';

/** The fields of a withdrawal row the expiry job reads. */
export interface PayoutRow {
  _id: Types.ObjectId;
  user_id?: Types.ObjectId;
  status?: string;
  rejection_code?: string;
  currency?: string;
  method?: string;
  amount_total?: number;
  withdraw_fee_final?: number;
  coupon_id?: unknown;
  payout_correction_requested_at?: Date | null;
  payout_correction_expires_at?: Date | null;
  payout_correction_noticed_at?: Date | null;
  payout_correction_reminded_at?: Date | null;
}

/** The account fields the email channel rule reads (#3473, option B). */
export interface AccountFields {
  _id: Types.ObjectId;
  email?: string;
  email_verified?: boolean;
}

export type ExpiryWrite =
  | { readonly kind: 'skipped' }
  | {
      readonly kind: 'expired';
      readonly ended: PayoutRow;
      readonly companionAmountTotal: number;
    };

/** Thrown inside the expiry transaction, so the whole request rolls back. */
export class PayoutDetailsExpiryBlockedError extends Error {
  constructor(readonly reason: 'companion_reserved' | 'companion_mismatch') {
    super(reason);
    this.name = 'PayoutDetailsExpiryBlockedError';
  }
}

/**
 * Storage boundary for the payout-details expiry sweep (#3473).
 * Keeps Mongoose models, connections, and sessions out of
 * `PayoutDetailsExpiryService`.
 */
export abstract class PayoutDetailsExpiryPort {
  abstract groupAwaitingByUser(
    filter: Record<string, unknown>,
  ): Promise<Array<{ _id: Types.ObjectId | null; requests: number }>>;

  abstract findAwaitingRows(
    filter: Record<string, unknown>,
    sort: Record<string, 1 | -1>,
    limit?: number,
  ): Promise<PayoutRow[]>;

  abstract countAwaitingRows(filter: Record<string, unknown>): Promise<number>;

  abstract findAccountsByIds(
    userIds: readonly Types.ObjectId[],
  ): Promise<AccountFields[]>;

  abstract findLiveCompanions(parentIds: readonly Types.ObjectId[]): Promise<
    Array<{
      parent_withdraw_id?: Types.ObjectId | string;
      amount_total?: number;
    }>
  >;

  abstract compareAndSetStampDeadline(input: {
    id: Types.ObjectId;
    requestedAt: Date | null;
    expiresAt: Date;
  }): Promise<boolean>;

  abstract compareAndSetRestartDeadline(input: {
    id: Types.ObjectId;
    previousExpiresAt: Date;
    requestedAt: Date | null;
    restarted: Date;
  }): Promise<boolean>;

  abstract recordDeadlineNoticeSent(input: {
    id: Types.ObjectId;
    expiresAt: Date;
    requestedAt: Date | null;
    noticedAt: Date;
  }): Promise<void>;

  abstract claimReminder(input: {
    id: Types.ObjectId;
    expiresAt: Date;
    requestedAt: Date | null;
    remindedAt: Date;
  }): Promise<boolean>;

  abstract clearHeldClock(input: {
    id: Types.ObjectId;
    expiresAt: Date | null;
    noticedAt: Date | null;
    requestedAt: Date | null;
  }): Promise<boolean>;

  abstract clearRefusedNotice(input: {
    id: Types.ObjectId;
    expiresAt: Date | null;
    noticedAt: Date | null;
    requestedAt: Date | null;
  }): Promise<boolean>;

  abstract readWithdrawPrimary(id: Types.ObjectId): Promise<PayoutRow | null>;

  abstract expireOneInTransaction(input: {
    id: Types.ObjectId;
    requestedAt: Date | null;
    expiresAt: Date;
    actorId: string;
    rejectionReason: string;
    onFencePending: () => void;
    onFencePassed: () => void;
  }): Promise<ExpiryWrite>;
}
