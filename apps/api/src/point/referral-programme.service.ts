import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';
import {
  REFERRAL_COPY_FIELDS,
  resolveReferralProgrammeOverrides,
  validateReferralProgrammeCopy,
  type ReferralCopyError,
  type ReferralCopyField,
  type ReferralProgrammeCopy,
  type ReferralProgrammeOverrides,
} from './referral-programme-copy';
import { ReferralProgramme } from './schemas/referral-programme.schema';

export interface ReferralProgrammeForApp {
  referral_bonus_percent: number;
  copy: ReferralProgrammeOverrides;
}

export interface ReferralProgrammeForAdmin {
  referral_bonus_percent: number;
  copy: ReferralProgrammeCopy;
  /** Stored sentences the app is currently refusing to serve, and why. */
  errors: ReferralCopyError[];
}

/**
 * The referral offer as one thing: the percentage and the words that describe
 * it, read and written together.
 *
 * Together on purpose. The percentage lives on the fee singleton and the
 * sentences live here, and a page that fetched them separately could show an
 * operator a rate from one moment beside copy from another — which is exactly
 * the state that produces a card promising a number nobody is paying.
 */
@Injectable()
export class ReferralProgrammeService {
  constructor(
    @InjectModel('FeeRate')
    private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralProgramme.name)
    private readonly programmeModel: Model<ReferralProgramme>,
  ) {}

  private async percent(): Promise<number> {
    const row = (await this.feeRateModel
      .findOne()
      .select('referral_bonus_percent')
      .lean()) as { referral_bonus_percent?: unknown } | null;
    const value = row?.referral_bonus_percent;
    return typeof value === 'number' && Number.isFinite(value)
      ? value
      : REFERRAL_BONUS_DEFAULT_PERCENT;
  }

  private async stored(): Promise<ReferralProgrammeCopy> {
    const row = (await this.programmeModel
      .findOne()
      .lean()) as unknown as Record<string, unknown> | null;
    if (!row) return {};
    const copy: ReferralProgrammeCopy = {};
    for (const field of REFERRAL_COPY_FIELDS) {
      const value = row[field];
      if (typeof value === 'string' && value.trim()) copy[field] = value;
    }
    return copy;
  }

  /**
   * What the customer app reads. Overrides only — every line also ships inside
   * the app, and anything withheld here simply leaves that sentence standing.
   */
  async getForApp(): Promise<ReferralProgrammeForApp> {
    const [referral_bonus_percent, stored] = await Promise.all([
      this.percent(),
      this.stored(),
    ]);
    return {
      referral_bonus_percent,
      copy: resolveReferralProgrammeOverrides(stored),
    };
  }

  /**
   * What the admin page reads: the raw text, plus whatever is wrong with it.
   *
   * Raw, not resolved. A sentence the app is refusing to serve has to be
   * visible in the box an operator can edit — otherwise the field looks empty,
   * they retype it, and it is rejected again for the same unseen reason.
   */
  async getForAdmin(): Promise<ReferralProgrammeForAdmin> {
    const [referral_bonus_percent, copy] = await Promise.all([
      this.percent(),
      this.stored(),
    ]);
    return {
      referral_bonus_percent,
      copy,
      errors: validateReferralProgrammeCopy(copy),
    };
  }

  /**
   * Write the operator's sentences, or refuse with every reason at once.
   *
   * Every reason, not the first: these are eight boxes on one form, and an
   * operator who fixes one problem per save learns the rules one rejection at a
   * time.
   */
  async save(
    input: ReferralProgrammeCopy,
    updatedBy: string,
  ): Promise<ReferralProgrammeForAdmin> {
    if (typeof updatedBy !== 'string' || !updatedBy.trim()) {
      throw new BadRequestException({
        message:
          'Referral copy cannot be saved without an identified operator.',
        errors: [
          {
            field: 'updated_by',
            reason:
              'These words are quoted to members as the terms of a payout, so a change has to carry a name.',
          },
        ],
      });
    }

    const trimmed: ReferralProgrammeCopy = {};
    const cleared: ReferralCopyField[] = [];
    for (const field of REFERRAL_COPY_FIELDS) {
      const raw = input?.[field];
      if (typeof raw !== 'string') continue;
      const value = raw.trim();
      if (value) trimmed[field] = value;
      else cleared.push(field);
    }

    /*
     * Judge the record the save would LEAVE, not the boxes it was handed.
     *
     * A caller that sends only what it changed can empty the English and leave
     * the Thai in place, and a check on the submitted fields alone sees nothing
     * wrong — there is no English there to complain about. The admin form sends
     * all eight boxes, so this costs it nothing; a partial PATCH is where it
     * earns its keep.
     *
     * The same read makes a partial save legal in the other direction: adding
     * the Thai half to a card that already has its English is a whole pair.
     */
    const current = await this.stored();
    const merged: ReferralProgrammeCopy = { ...current, ...trimmed };
    for (const field of cleared) delete merged[field];

    const errors = validateReferralProgrammeCopy(merged);
    if (errors.length) {
      throw new BadRequestException({
        message: 'The referral card wording was not saved.',
        errors,
      });
    }

    /*
     * `$unset` rather than storing "": an emptied pair is how an operator asks
     * for the app's own words back, and a stored empty string would render as a
     * blank line on the card instead.
     */
    const update: Record<string, unknown> = {
      $set: { ...trimmed, updated_by: updatedBy.trim() },
    };
    if (cleared.length) {
      update.$unset = Object.fromEntries(cleared.map((f) => [f, '']));
    }

    await this.programmeModel.updateOne({}, update, { upsert: true });
    return this.getForAdmin();
  }
}
