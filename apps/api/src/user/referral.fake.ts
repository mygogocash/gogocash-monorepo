import { Types } from 'mongoose';

import {
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralVisitRow,
} from './referral.port';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

/**
 * The referral store in memory. It compares as MongoDB does and never casts:
 * an ObjectId matches only an equal ObjectId, so a row holding the id as text
 * is not the member's row, and a present null field is not a missing one.
 */
export class FakeReferral extends ReferralPort {
  fail: Error | null = null;

  constructor(
    private readonly visits: Row[],
    private readonly programmes?: Row[],
  ) {
    super();
  }

  async findVisitsConvertedBy(
    userId: Types.ObjectId,
  ): Promise<ReferralVisitRow[]> {
    this.check();
    return this.visits
      .filter((row) => sameObjectId(row.converted_user_id, userId))
      .map((row) => ({ ...row }));
  }

  async findAnonymousVisitsOfView(viewId: string): Promise<ReferralVisitRow[]> {
    this.check();
    return this.visits
      .filter((row) => row.view_id === viewId && !('converted_user_id' in row))
      .map((row) => ({ ...row }));
  }

  async listConvertedMemberIds(): Promise<unknown[]> {
    this.check();
    const seen = new Map<string, unknown>();
    for (const row of this.visits) {
      if (!('converted_user_id' in row)) continue;
      const value = row.converted_user_id;
      seen.set(keyOf(value), value);
    }
    return [...seen.values()];
  }

  async readProgrammePayoutHold(): Promise<ReferralProgrammeHoldRow | null> {
    if (!this.programmes) {
      throw new TypeError('FakeReferral has no programme store');
    }
    this.check();
    const first = this.programmes[0];
    if (!first) return null;
    return 'referral_bonus_paused' in first
      ? { _id: first._id, referral_bonus_paused: first.referral_bonus_paused }
      : { _id: first._id };
  }

  private check(): void {
    if (this.fail) throw this.fail;
  }
}

function isObjectId(value: unknown): value is Types.ObjectId {
  return (
    typeof value === 'object' &&
    value !== null &&
    '_bsontype' in value &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

function sameObjectId(value: unknown, id: Types.ObjectId): boolean {
  return isObjectId(value) && id.equals(value);
}

function keyOf(value: unknown): string {
  if (value === null) return 'null';
  if (isObjectId(value)) return `oid:${value.toHexString()}`;
  return `${typeof value}:${String(value)}`;
}
