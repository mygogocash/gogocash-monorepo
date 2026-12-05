import { Types } from 'mongoose';

import type { ReferralMemberStep } from './referral-member-step';
import {
  type ReferralCodeAllocation,
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralTrailEntry,
  type ReferralVisitConversion,
  type ReferralVisitRow,
} from './referral.port';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

/**
 * The referral store in memory. It compares as MongoDB does and never casts:
 * an ObjectId matches only an equal ObjectId, so a row holding the id as text
 * is not the member's row, and a present null field is not a missing one.
 * A write replaces each changed row with a changed copy, so a seeded fixture
 * object is never edited in place.
 */
export class FakeReferral extends ReferralPort {
  fail: Error | null = null;

  constructor(
    private readonly visits: Row[],
    private readonly programmes?: Row[],
    private readonly users?: Row[],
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

  async addConvertedVisitStep(
    userId: Types.ObjectId,
    step: ReferralMemberStep,
    at: Date,
  ): Promise<void> {
    this.check();
    this.rewrite(
      (row) => sameObjectId(row.converted_user_id, userId),
      (row) => {
        const reached = Array.isArray(row.steps_reached)
          ? [...(row.steps_reached as unknown[])]
          : [];
        if (!reached.includes(step)) reached.push(step);
        return { ...row, steps_reached: reached, last_seen_at: at };
      },
    );
  }

  async appendConsentedConvertedTrail(
    userId: Types.ObjectId,
    entry: ReferralTrailEntry,
    keep: number,
  ): Promise<void> {
    this.check();
    this.rewrite(
      (row) =>
        row.consent_granted === true &&
        sameObjectId(row.converted_user_id, userId),
      (row) => {
        const trail = [
          ...(Array.isArray(row.trail) ? (row.trail as unknown[]) : []),
          { at: entry.at, step: entry.step },
        ];
        return { ...row, trail: keep > 0 ? trail.slice(-keep) : [] };
      },
    );
  }

  async convertAnonymousVisitsOfView(
    conversion: ReferralVisitConversion,
  ): Promise<number> {
    this.check();
    return this.rewrite(
      (row) =>
        !('converted_user_id' in row) &&
        row.view_id === conversion.viewId &&
        row.first_seen_at instanceof Date &&
        row.first_seen_at.getTime() <= conversion.joinedAt.getTime(),
      ({ expires_at: _expiry, ...row }) => {
        const reached = Array.isArray(row.steps_reached)
          ? [...(row.steps_reached as unknown[])]
          : [];
        if (!reached.includes('signup_completed')) {
          reached.push('signup_completed');
        }
        return {
          ...row,
          steps_reached: reached,
          converted_at: conversion.at,
          converted_user_id: conversion.memberId,
        };
      },
    );
  }

  async deleteAnonymousVisitsOfView(viewId: string): Promise<number> {
    this.check();
    return this.remove(
      (row) => row.view_id === viewId && !('converted_user_id' in row),
    );
  }

  async deleteVisitsConvertedBy(userId: Types.ObjectId): Promise<number> {
    this.check();
    return this.remove((row) => sameObjectId(row.converted_user_id, userId));
  }

  async setReferralCodeIfUnset(
    userId: Types.ObjectId,
    code: string,
  ): Promise<ReferralCodeAllocation> {
    if (!this.users) {
      throw new TypeError('FakeReferral has no user store');
    }
    this.check();
    const index = this.users.findIndex(
      (row) => sameObjectId(row._id, userId) && hasNoReferralCode(row),
    );
    if (index === -1) return 'unchanged';
    // The unique index covers non-empty text codes only.
    if (this.users.some((row) => row.referral_code === code)) {
      return 'duplicate';
    }
    this.users[index] = { ...this.users[index], referral_code: code };
    return 'set';
  }

  /** Replaces each matching row with a changed copy; answers the count. */
  private rewrite(
    matches: (row: Row) => boolean,
    change: (row: Row) => Row,
  ): number {
    let changed = 0;
    this.visits.forEach((row, index) => {
      if (!matches(row)) return;
      this.visits[index] = change(row);
      changed += 1;
    });
    return changed;
  }

  /** Removes each matching row from the store; answers the count. */
  private remove(matches: (row: Row) => boolean): number {
    const before = this.visits.length;
    const keptRows = this.visits.filter((row) => !matches(row));
    this.visits.splice(0, this.visits.length, ...keptRows);
    return before - keptRows.length;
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

/** The field absent, null or empty, as the allocation filter matches. */
function hasNoReferralCode(row: Row): boolean {
  return (
    !('referral_code' in row) ||
    row.referral_code === null ||
    row.referral_code === ''
  );
}

function keyOf(value: unknown): string {
  if (value === null) return 'null';
  if (isObjectId(value)) return `oid:${value.toHexString()}`;
  return `${typeof value}:${String(value)}`;
}
