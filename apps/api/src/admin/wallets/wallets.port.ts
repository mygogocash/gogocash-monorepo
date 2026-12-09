import type { Types } from 'mongoose';

import type { AppendActivityInput } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import type {
  CompensationOrderInput,
  CompensationOrderRecord,
} from '../rewards/compensation-order';
import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type { WalletAdjustmentEffect } from './wallet-adjustment-command';

export type WalletFindAllUserRow = {
  _id?: unknown;
  email?: string;
  username?: string;
  country?: string;
  wallet_frozen?: boolean;
  createdAt?: unknown;
};

export type WalletAdjustCommitInput = {
  userId: string;
  effect: WalletAdjustmentEffect;
  actor: AdminActor;
  idempotencyKey: string;
  refuseClosedAccount: boolean;
  refuseDisabledAccount: boolean;
  beforeWrite?: (session: unknown) => Promise<void>;
  activity: (adjustmentId: string) => AppendActivityInput;
};

/**
 * Storage boundary for admin wallet management (`WalletsService`).
 * Keeps Mongoose models, connections, and sessions out of the service.
 */
export abstract class WalletsPort {
  abstract findUsersPage(input: {
    filter: Record<string, unknown>;
    skip: number;
    limit: number;
  }): Promise<{ users: WalletFindAllUserRow[]; total: number }>;

  abstract findUserById(
    userId: string,
  ): Promise<Record<string, unknown> | null>;

  abstract findUserActivityRecords(userId: Types.ObjectId): Promise<{
    conversions: Record<string, unknown>[];
    withdrawals: Record<string, unknown>[];
  }>;

  abstract findWalletAdjustments(
    userId: Types.ObjectId,
  ): Promise<Record<string, unknown>[]>;

  abstract changeFreezeState(input: {
    userId: string;
    freeze: boolean;
    reason: string;
    now: Date;
    actor: AdminActor;
    access: AdminGeoAccess;
  }): Promise<Record<string, unknown> | null>;

  abstract hasCompensationDeps(): boolean;

  abstract resolveCompensationShop(
    orderInput: CompensationOrderInput,
  ): Promise<CompensationOrderRecord>;

  abstract assertRewardKeyAndCompensation(input: {
    idempotencyKey: string;
    userId: string;
    needsOrder: boolean;
    compensationOrder: CompensationOrderRecord | null;
    session: unknown;
  }): Promise<void>;

  abstract commitAdjustment(
    input: WalletAdjustCommitInput,
  ): Promise<Record<string, unknown>>;

  abstract resolveCashbackRequest(input: {
    conversionId: number;
    action: 'approve' | 'reject';
    nextStatus: string;
    decision: {
      action: 'approve' | 'reject';
      reason: string | null;
      admin_actor_id: string;
      admin_actor_label: string;
      resolved_at: Date;
    };
    pendingRequestFilter: Record<string, unknown>;
    actor: AdminActor;
    access: AdminGeoAccess;
  }): Promise<Record<string, unknown> | undefined>;
}

export function isWalletsPort(value: unknown): value is WalletsPort {
  return (
    value instanceof WalletsPort ||
    (typeof value === 'object' &&
      value !== null &&
      typeof (value as WalletsPort).commitAdjustment === 'function' &&
      typeof (value as WalletsPort).changeFreezeState === 'function')
  );
}
