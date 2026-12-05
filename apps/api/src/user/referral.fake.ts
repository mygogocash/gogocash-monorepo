import { Types } from 'mongoose';

import {
  type ReferralCodeEntryRow,
  type ReferralFunnelCell,
  type ReferralLinkOpenRow,
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralVisitRow,
  type ReferralVisitStepsBefore,
  type ReferralVisitStepWrite,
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
    /* #6467 Part 6: the stores the funnel writes reach. */
    private readonly funnelDays: Row[] = [],
    private readonly linkOpens: Row[] = [],
    private readonly codeEntries: Row[] = [],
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

  /**
   * The visitor record of the key, or failing that the record the unique
   * (view id, code) fence gives the key to: a linked one. A new record is
   * created only when the key has none, and starts with the schema's empty
   * trail, as an upsert's inserted defaults do on MongoDB.
   */
  async writeVisitStep(
    write: ReferralVisitStepWrite,
  ): Promise<ReferralVisitStepsBefore | null> {
    this.check();
    const held = this.visits.find(
      (row) =>
        row.referral_code === write.key.referral_code &&
        row.view_id === write.key.view_id,
    );
    const visitor = held !== undefined && !('converted_user_id' in held);
    const before = held ? { steps_reached: copy(held.steps_reached) } : null;
    const row: Row = held ?? {
      _id: new Types.ObjectId(),
      ...write.key,
      first_seen_at: write.visitor.first_seen_at,
      link_shape: write.visitor.link_shape,
      trail: [],
    };
    addToSet(row, write.step);
    row.consent_granted = write.consent_granted;
    row.device = write.device;
    row.last_seen_at = write.at;
    if (!held || visitor) row.expires_at = write.visitor.expires_at;
    if (write.trailCap !== null) {
      pushTrail(row, { step: write.step, at: write.at }, write.trailCap);
    }
    if (!held) this.visits.push(row);
    return before;
  }

  async markMemberStepReached(
    userId: Types.ObjectId,
    step: string,
    at: Date,
  ): Promise<void> {
    this.check();
    for (const row of this.visits) {
      if (!sameObjectId(row.converted_user_id, userId)) continue;
      addToSet(row, step);
      row.last_seen_at = at;
    }
  }

  async appendMemberStepTrail(
    userId: Types.ObjectId,
    entry: { at: Date; step: string },
    trailCap: number,
  ): Promise<void> {
    this.check();
    for (const row of this.visits) {
      if (row.consent_granted !== true) continue;
      if (!sameObjectId(row.converted_user_id, userId)) continue;
      pushTrail(row, { step: entry.step, at: entry.at }, trailCap);
    }
  }

  async countFunnelStep(cell: ReferralFunnelCell): Promise<void> {
    this.check();
    const held = this.funnelDays.find(
      (row) =>
        row.consent_granted === cell.consent_granted &&
        row.day === cell.day &&
        row.device === cell.device &&
        row.step === cell.step,
    );
    if (held) {
      held.count = (held.count as number) + 1;
      return;
    }
    this.funnelDays.push({ _id: new Types.ObjectId(), ...cell, count: 1 });
  }

  async recordLinkOpen(open: ReferralLinkOpenRow): Promise<void> {
    this.check();
    this.linkOpens.push({
      _id: new Types.ObjectId(),
      referral_code: open.referral_code,
      link_shape: open.link_shape,
      resolved: open.resolved,
      expires_at: open.expires_at,
    });
  }

  async recordCodeEntry(entry: ReferralCodeEntryRow): Promise<void> {
    this.check();
    this.codeEntries.push({
      _id: new Types.ObjectId(),
      ...(entry.resolved_inviter_id
        ? { resolved_inviter_id: entry.resolved_inviter_id }
        : {}),
      source: entry.source,
      typed: entry.typed,
      user_id: entry.user_id,
    });
  }

  private check(): void {
    if (this.fail) throw this.fail;
  }
}

function copy(value: unknown): unknown {
  return Array.isArray(value) ? [...value] : value;
}

function addToSet(row: Row, step: string): void {
  const steps = Array.isArray(row.steps_reached) ? row.steps_reached : [];
  row.steps_reached = steps.includes(step) ? [...steps] : [...steps, step];
}

function pushTrail(
  row: Row,
  entry: { step: string; at: Date },
  trailCap: number,
): void {
  const trail = Array.isArray(row.trail) ? row.trail : [];
  row.trail = [...trail, entry].slice(-trailCap);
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
