import { Injectable, Optional, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';

import type { ReferralMemberStep } from './referral-member-step';
import {
  type ReferralCodeAllocation,
  type ReferralCodeEntryRow,
  type ReferralFunnelCell,
  type ReferralLinkOpenRow,
  ReferralPort,
  type ReferralProgrammeHoldRow,
  type ReferralTrailEntry,
  type ReferralVisitConversion,
  type ReferralVisitRow,
  type ReferralVisitStepsBefore,
  type ReferralVisitStepWrite,
} from './referral.port';
import { PostgresReferralAdapter } from './referral.postgres.adapter';
import { ReferralCodeEntry } from './schemas/referral-code-entry.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralLinkOpen } from './schemas/referral-link-open.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { User } from './schemas/user.schema';

/** Only match a member who has no code yet: never overwrite one. */
const NO_REFERRAL_CODE = {
  $or: [
    { referral_code: { $exists: false } },
    { referral_code: null },
    { referral_code: '' },
  ],
};

/**
 * The duplicate test `ensureUserReferralCode` made before the move, kept
 * exactly: code 11000 on the error itself. The shared `isMongoDuplicateKey`
 * would also take 11001 and a `writeErrors` entry, which the helper treated
 * as a store failure (no retry), so those still reject here.
 */
function isReferralCodeDuplicate(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: number }).code === 11000
  );
}

/**
 * The referral funnel's MongoDB store (#6467 Parts 4, 6, 7 and 8). Each
 * method sends the command its caller sent before the move: the same filter
 * and update, the same lean or hydrated read and the same use of `.exec()`
 * (none of the Part 6, 7 or 8 writes used it). Store errors are never caught
 * here, except the one duplicate key that `writeVisitStep` reads as "this
 * record is linked" and the duplicate key that `setReferralCodeIfUnset`
 * answers as `'duplicate'`.
 */
@Injectable()
export class MongoReferralAdapter extends ReferralPort {
  constructor(
    @InjectModel(ReferralVisit.name)
    private readonly visitModel: Model<ReferralVisit>,
    /*
     * Optional because the funnel helpers build this adapter over the visit
     * model their callers hand them, which carries no programme. The module
     * graph always supplies it (UserModule registers the schema).
     */
    @Optional()
    @InjectModel(ReferralProgramme.name)
    private readonly programmeModel?: Model<ReferralProgramme>,
    /*
     * #6467 Part 8: the member store, for the referral code allocation.
     * Optional for the same reason: `ensureUserReferralCode` builds this
     * adapter over the user model its caller hands it (`over`). The module
     * graph always supplies it.
     */
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    /*
     * #6467 Part 6: the stores of the funnel writes. Optional for the same
     * reason: a helper builds this adapter over only the models its caller
     * handed it (`over`). The module graph always supplies them.
     */
    @Optional()
    @InjectModel(ReferralFunnelDay.name)
    private readonly funnelDayModel?: Model<ReferralFunnelDay>,
    @Optional()
    @InjectModel(ReferralLinkOpen.name)
    private readonly linkOpenModel?: Model<ReferralLinkOpen>,
    @Optional()
    @InjectModel(ReferralCodeEntry.name)
    private readonly codeEntryModel?: Model<ReferralCodeEntry>,
  ) {
    super();
  }

  /**
   * The adapter over the models a helper's caller handed it, for the helpers
   * that keep their model-taking signatures. A method whose model was not
   * handed over rejects with a TypeError.
   */
  static over(models: {
    visitModel?: unknown;
    userModel?: unknown;
    funnelModel?: unknown;
    linkOpenModel?: unknown;
    codeEntryModel?: unknown;
  }): MongoReferralAdapter {
    return new MongoReferralAdapter(
      models.visitModel as never,
      undefined,
      models.userModel as never,
      models.funnelModel as never,
      models.linkOpenModel as never,
      models.codeEntryModel as never,
    );
  }

  /** Was `referral-member-step.ts` `recordReferralMemberStep`. */
  async findVisitsConvertedBy(
    userId: Types.ObjectId,
  ): Promise<ReferralVisitRow[]> {
    return (await this.visitModel
      .find({ converted_user_id: userId })
      .lean()
      .exec()) as unknown as ReferralVisitRow[];
  }

  /** Was `referral-view-forget.ts` `summariseReferralView` (no `.exec()`). */
  async findAnonymousVisitsOfView(viewId: string): Promise<ReferralVisitRow[]> {
    return (await this.visitModel
      .find({ converted_user_id: { $exists: false }, view_id: viewId })
      .lean()) as unknown as ReferralVisitRow[];
  }

  /** Was `referral-step-advance.ts` `advanceReferralMemberSteps`. */
  async listConvertedMemberIds(): Promise<unknown[]> {
    return (await this.visitModel.distinct('converted_user_id', {
      converted_user_id: { $exists: true },
    })) as unknown[];
  }

  /** Was `user.service.ts` `ownReferralBonusEligible`. */
  async readProgrammePayoutHold(): Promise<ReferralProgrammeHoldRow | null> {
    if (!this.programmeModel) {
      throw new TypeError(
        'MongoReferralAdapter has no ReferralProgramme model',
      );
    }
    return (await this.programmeModel
      .findOne()
      .select('referral_bonus_paused')
      .lean()
      .exec()) as unknown as ReferralProgrammeHoldRow | null;
  }

  /**
   * Was `referral-visit.ts` `writeVisit`: the one write a beacon makes to its
   * (view id x code) record, shaped by whose record it is.
   *
   * The visitor filter refuses a record linked to a member at sign-up, so on
   * one the upsert tries to insert a second row for the same pair and the
   * unique index rejects it. That rejection is the signal to write the
   * linked record instead, which gets the same steps, trail and sight but
   * never an expiry. Each write carries its own condition, so there is no
   * read-then-write window for a sign-up to fall into.
   *
   * The same rejection is what two first beacons from one visitor racing
   * each other look like. MongoDB retries that case by itself only when the
   * filter is nothing but the unique key, which the visitor filter is not.
   * So when no linked record answers, the visitor write is made once more,
   * and now finds the row the other request created. The pre-image is
   * hydrated, as before the move; only its steps are answered.
   */
  async writeVisitStep(
    write: ReferralVisitStepWrite,
  ): Promise<ReferralVisitStepsBefore | null> {
    const key = {
      referral_code: write.key.referral_code,
      view_id: write.key.view_id,
    };
    const set = {
      consent_granted: write.consent_granted,
      device: write.device,
      last_seen_at: write.at,
    };
    const update: Record<string, unknown> = {
      $addToSet: { steps_reached: write.step },
      $set: set,
    };
    if (write.trailCap !== null) {
      update.$push = {
        trail: {
          $each: [{ at: write.at, step: write.step }],
          $slice: -write.trailCap,
        },
      };
    }

    const writeVisitorRecord = () =>
      this.visitModel.findOneAndUpdate(
        { ...key, converted_user_id: { $exists: false } },
        {
          ...update,
          $set: { ...set, expires_at: write.visitor.expires_at },
          $setOnInsert: {
            first_seen_at: write.visitor.first_seen_at,
            link_shape: write.visitor.link_shape,
          },
        },
        { returnDocument: 'before', upsert: true },
      );

    try {
      return stepsBefore(await writeVisitorRecord());
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }

    const linked = await this.visitModel.findOneAndUpdate(
      { ...key, converted_user_id: { $exists: true } },
      update,
      { returnDocument: 'before' },
    );
    return stepsBefore(linked ?? (await writeVisitorRecord()));
  }

  /** Was `referral-member-step.ts` `recordReferralMemberStep`, first write. */
  async addConvertedVisitStep(
    userId: Types.ObjectId,
    step: ReferralMemberStep,
    at: Date,
  ): Promise<void> {
    await this.visitModel.updateMany(
      { converted_user_id: userId },
      { $addToSet: { steps_reached: step }, $set: { last_seen_at: at } },
    );
  }

  /** Was `referral-member-step.ts` `recordReferralMemberStep`, second write. */
  async appendConsentedConvertedTrail(
    userId: Types.ObjectId,
    entry: ReferralTrailEntry,
    keep: number,
  ): Promise<void> {
    await this.visitModel.updateMany(
      { consent_granted: true, converted_user_id: userId },
      {
        $push: {
          trail: {
            $each: [{ at: entry.at, step: entry.step }],
            $slice: -keep,
          },
        },
      },
    );
  }

  /** Was `referral-visit-conversion.ts` `convertReferralVisitToMember`. */
  async convertAnonymousVisitsOfView(
    conversion: ReferralVisitConversion,
  ): Promise<number> {
    const converted = (await this.visitModel.updateMany(
      {
        converted_user_id: { $exists: false },
        first_seen_at: { $lte: conversion.joinedAt },
        view_id: conversion.viewId,
      },
      {
        $addToSet: { steps_reached: 'signup_completed' },
        $set: {
          converted_at: conversion.at,
          converted_user_id: conversion.memberId,
        },
        $unset: { expires_at: '' },
      },
    )) as { modifiedCount?: number } | null;
    return Number(converted?.modifiedCount ?? 0);
  }

  /** Was `referral-view-forget.ts` `forgetReferralView`. */
  async deleteAnonymousVisitsOfView(viewId: string): Promise<number> {
    const result = (await this.visitModel.deleteMany({
      converted_user_id: { $exists: false },
      view_id: viewId,
    })) as { deletedCount?: number } | null;
    return Number(result?.deletedCount ?? 0);
  }

  /** Was `user.service.ts` `purgeDueAccountDeletions`. */
  async deleteVisitsConvertedBy(userId: Types.ObjectId): Promise<number> {
    const result = (await this.visitModel.deleteMany({
      converted_user_id: userId,
    })) as { deletedCount?: number } | null;
    return Number(result?.deletedCount ?? 0);
  }

  /**
   * Was `referral-code.util.ts` `ensureUserReferralCode`: the same filter
   * and update, through the same model, with no session (#6564). The
   * duplicate-key read moved here with it, unchanged: code 11000 is the
   * answer `'duplicate'`, and every other store error rejects.
   */
  async setReferralCodeIfUnset(
    userId: Types.ObjectId,
    code: string,
  ): Promise<ReferralCodeAllocation> {
    if (!this.userModel) {
      throw new TypeError('MongoReferralAdapter has no User model');
    }
    try {
      const result = await this.userModel.updateOne(
        { _id: userId, ...NO_REFERRAL_CODE },
        { $set: { referral_code: code } },
      );
      return (result?.modifiedCount ?? 0) > 0 ? 'set' : 'unchanged';
    } catch (error) {
      if (isReferralCodeDuplicate(error)) return 'duplicate';
      throw error;
    }
  }

  /**
   * Was the day tally write of `referral-visit.ts` and
   * `referral-member-step.ts`. The filter is the cell's unique key and
   * nothing else, so MongoDB retries a lost insert race by itself.
   */
  async countFunnelStep(cell: ReferralFunnelCell): Promise<void> {
    if (!this.funnelDayModel) {
      throw new TypeError(
        'MongoReferralAdapter has no ReferralFunnelDay model',
      );
    }
    await this.funnelDayModel.updateOne(
      {
        consent_granted: cell.consent_granted,
        day: cell.day,
        device: cell.device,
        step: cell.step,
      },
      { $inc: { count: 1 } },
      { upsert: true },
    );
  }

  /** Was `referral-link-open.ts` `recordReferralLinkOpen`. */
  async recordLinkOpen(open: ReferralLinkOpenRow): Promise<void> {
    if (!this.linkOpenModel) {
      throw new TypeError('MongoReferralAdapter has no ReferralLinkOpen model');
    }
    await this.linkOpenModel.create({
      referral_code: open.referral_code,
      link_shape: open.link_shape,
      resolved: open.resolved,
      expires_at: open.expires_at,
    });
  }

  /** Was `referral-code-entry.ts` `recordReferralCodeEntry`. */
  async recordCodeEntry(entry: ReferralCodeEntryRow): Promise<void> {
    if (!this.codeEntryModel) {
      throw new TypeError(
        'MongoReferralAdapter has no ReferralCodeEntry model',
      );
    }
    await this.codeEntryModel.create({
      ...(entry.resolved_inviter_id
        ? { resolved_inviter_id: entry.resolved_inviter_id }
        : {}),
      source: entry.source,
      typed: entry.typed,
      user_id: entry.user_id,
    });
  }
}

export const REFERRAL_PORT_PROVIDER: FactoryProvider = {
  provide: ReferralPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(ReferralVisit.name), optional: true },
    { token: getModelToken(ReferralProgramme.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(ReferralFunnelDay.name), optional: true },
    { token: getModelToken(ReferralLinkOpen.name), optional: true },
    { token: getModelToken(ReferralCodeEntry.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    visitModel?: Model<ReferralVisit>,
    programmeModel?: Model<ReferralProgramme>,
    userModel?: Model<User>,
    funnelDayModel?: Model<ReferralFunnelDay>,
    linkOpenModel?: Model<ReferralLinkOpen>,
    codeEntryModel?: Model<ReferralCodeEntry>,
  ): ReferralPort => {
    if (resolveDataStoreConfig().store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresReferralAdapter(pool);
    }
    if (!visitModel) {
      throw new Error(
        'ReferralVisit Mongoose model is required when DATA_STORE=mongo',
      );
    }
    return new MongoReferralAdapter(
      visitModel,
      programmeModel,
      userModel,
      funnelDayModel,
      linkOpenModel,
      codeEntryModel,
    );
  },
};

/** A unique index refused the write. Read here only, never by a caller. */
function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 11000;
}

/** The pre-image's steps as a plain value, or null when there was none. */
function stepsBefore(before: unknown): ReferralVisitStepsBefore | null {
  if (before === null || before === undefined) return null;
  const steps = (before as { steps_reached?: unknown }).steps_reached;
  return { steps_reached: Array.isArray(steps) ? [...steps] : steps };
}
