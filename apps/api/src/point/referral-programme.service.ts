import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
  type OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE,
  adminV2ReferralHoldReasonText,
} from '@gogocash/contracts';
import type { ClientSession, Model } from 'mongoose';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';

import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { REFERRAL_BONUS_DEFAULT_PERCENT } from './referral-bonus';
import { planStartLineStamp, readStoredDate } from './referral-bonus-launch';
import { isReferralV2Enabled } from 'src/quest-task-engine/referral-v2';
import {
  REFERRAL_COPY_FIELDS,
  resolveReferralProgrammeOverrides,
  validateReferralProgrammeCopy,
  type ReferralCopyError,
  type ReferralCopyField,
  type ReferralProgrammeCopy,
  type ReferralProgrammeOverrides,
} from './referral-programme-copy';
import {
  REFERRAL_PROGRAMME_SINGLETON_KEY,
  ReferralProgramme,
} from './schemas/referral-programme.schema';
import {
  resolveInviterRewardSettings,
  validateBonusPeriodPatch,
  validateInviterRewardPatch,
  type InviterRewardSettings,
} from './referral-reward-settings';
import {
  bonusPeriodDateForAdmin,
  bonusPeriodEndsAt,
  bonusPeriodStartsAt,
} from './referral-bonus-period-days';

export interface ReferralProgrammeForApp {
  referral_bonus_percent: number;
  /**
   * How many of one friend's approved purchases pay the inviter, and the days
   * a newly referred friend gets to shop (#2598). The card and the invite row
   * quote these, so they must be the values the engine runs on, not copies
   * baked into the app.
   */
  inviter_max_conversions: number;
  friend_purchase_window_days: number;
  /**
   * Whether a friend who signs up NOW earns their inviter a bonus (#3101).
   * The app must not promise a bonus to a new friend while this is off.
   */
  referral_bonus_enabled: boolean;
  copy: ReferralProgrammeOverrides;
}

/** The fields an operator edits, as stored. */
const REFERRAL_REWARD_FIELDS = [
  'inviter_reward_percent',
  'inviter_max_cap',
  'inviter_max_conversions',
  'friend_purchase_window_days',
  // Not numbers, unlike their neighbours — see the save path, which must not
  // coerce them. A switch read through Number() would be 0, i.e. always off.
  'referral_bonus_enabled',
  'referral_bonus_paused',
] as const;

/** The two switches among the fields above, which are stored as booleans. */
const REFERRAL_REWARD_BOOLEAN_FIELDS = new Set<string>([
  'referral_bonus_enabled',
  'referral_bonus_paused',
]);

/**
 * The campaign's own fields, kept apart from the everyday numbers above.
 *
 * Two reasons they cannot share that loop: two of them are DATES, which the
 * numeric branch would drop on the floor, and all four must be CLEARABLE — an
 * operator switching a campaign off sends nulls, and a null has to remove the
 * stored value rather than being ignored as "not a number".
 */
const REFERRAL_CAMPAIGN_FIELDS = [
  'bonus_period_starts_at',
  'bonus_period_ends_at',
  'bonus_period_max_conversions',
  'bonus_period_max_cap',
] as const;

const REFERRAL_CAMPAIGN_DATE_FIELDS = new Set<string>([
  'bonus_period_starts_at',
  'bonus_period_ends_at',
]);

/**
 * What a save may carry. The period's two dates arrive from the admin as ISO
 * strings (SaveReferralProgrammeDto) and are parsed by the campaign loop in
 * `save`, so they are typed wider than the stored Date (#5239).
 */
type ReferralProgrammeSaveInput = ReferralProgrammeCopy &
  Partial<
    Omit<
      InviterRewardSettings,
      'bonus_period_starts_at' | 'bonus_period_ends_at'
    >
  > & {
    bonus_period_starts_at?: string | Date | null;
    bonus_period_ends_at?: string | Date | null;
    /** #3960: why payouts are paused or resumed; for the activity event only. */
    hold_reason?: string | null;
    /**
     * #5263: the `updated_at` the admin read (`getForAdmin`). Not a setting: a
     * precondition. Null counts as left out.
     */
    expected_updated_at?: string | null;
  };

/*
 * #5239: THE PAYOUTS HOLD IS SAVED ON ITS OWN.
 *
 * The classic Inviter reward form sent the hold with every rules save, so a
 * form opened before somebody put payouts on hold sent the old "running" value
 * back and released the hold. A save that carries the hold together with any
 * other field is refused, so no rules save, from any page or any tab left open,
 * can move it. The redesign page already sends Pause and Resume on their own.
 */
const HOLD_SAVED_ALONE_MESSAGE =
  'Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.';

/**
 * #3960 item 3: the hold may carry its reason, and nothing else. The reason
 * changes no setting, so it cannot release or move a hold. #5263: the version
 * the page read is no setting either, so a Pause or Resume may carry it.
 */
const HOLD_SAVE_FIELDS = new Set([
  'referral_bonus_paused',
  'hold_reason',
  'expected_updated_at',
]);

/**
 * #5263: refused when the record changed since the admin read it, so a stale
 * save never lands over a newer one. The words are the admin's own.
 */
const REFERRAL_PROGRAMME_CHANGED_MESSAGE =
  'This was changed since you opened it. Reload and try again.';

function referralProgrammeChanged(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'REFERRAL_PROGRAMME_CHANGED',
    message: REFERRAL_PROGRAMME_CHANGED_MESSAGE,
  });
}

/**
 * #5263: the version a save was made against, or none. Null and a missing
 * value both mean none, so an older admin build keeps saving (last write wins).
 */
function loadedVersionOf(input: object | null | undefined): Date | undefined {
  const value = (input as Record<string, unknown> | null | undefined)
    ?.expected_updated_at;
  if (value === undefined || value === null) return undefined;
  const version = typeof value === 'string' ? new Date(value) : null;
  if (!version || Number.isNaN(version.getTime())) {
    throw new BadRequestException(
      'expected_updated_at must be an ISO-8601 timestamp.',
    );
  }
  return version;
}

function holdSentWithOtherSettings(input: object | null | undefined): boolean {
  if (!input) return false;
  const fields = input as Record<string, unknown>;
  if (typeof fields.referral_bonus_paused !== 'boolean') return false;
  return Object.keys(fields).some(
    (field) => !HOLD_SAVE_FIELDS.has(field) && fields[field] !== undefined,
  );
}

/** The reason as the activity event records it: trimmed, or null for none. */
function holdReasonOf(input: object | null | undefined): string | null {
  return adminV2ReferralHoldReasonText(
    (input as Record<string, unknown> | null | undefined)?.hold_reason,
  );
}

/**
 * #3960 item 3: a reason belongs to a Pause or a Resume. Sent without one it
 * would describe nothing, so it is refused rather than dropped. A blank one is
 * no reason anywhere (review F6), so it is never refused for being blank.
 */
function holdReasonSentWithoutHold(input: object | null | undefined): boolean {
  if (!input) return false;
  return (
    holdReasonOf(input) !== null &&
    typeof (input as Record<string, unknown>).referral_bonus_paused !==
      'boolean'
  );
}

/** What a Pause or Resume asks for: the hold's new value and its reason. */
type HoldSave = { to: boolean; reason: string | null };

/** One change as the row's `summary` names it; a reason never appears there. */
function summaryClause(change: ReferralProgrammeChange): string {
  // Review F3: free text stays in `changes` (and so the row's metadata) only,
  // so a reason cannot forge or hide a clause of the summary.
  if (change.field === 'hold_reason') return 'hold_reason (see changes)';
  return `${change.field} ${String(change.from)} → ${String(change.to)}`;
}

/**
 * The resolved reward as the admin reads it. The special bonus period's two
 * dates are ISO instants written in Bangkok time, so the date part is the day
 * an operator typed (#5239). The engine keeps reading Dates.
 */
export type ReferralRewardForAdmin = Omit<
  InviterRewardSettings,
  'bonus_period_starts_at' | 'bonus_period_ends_at'
> & {
  bonus_period_starts_at: string | null;
  bonus_period_ends_at: string | null;
};

export interface ReferralProgrammeForAdmin {
  referral_bonus_percent: number;
  copy: ReferralProgrammeCopy;
  /** The three numbers, resolved — what the engine will actually run on. */
  reward: ReferralRewardForAdmin;
  /** Stored sentences the app is currently refusing to serve, and why. */
  errors: ReferralCopyError[];
  /**
   * #5263: the record's version, to send back as `expected_updated_at`. Null
   * when nothing is stored yet. Read before the settings, so a save made
   * between the two reads makes this version older than what is shown: a
   * refusal, never a stale save that lands.
   */
  updated_at: string | null;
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
export class ReferralProgrammeService implements OnModuleInit {
  private readonly logger = new Logger(ReferralProgrammeService.name);

  constructor(
    @InjectModel('FeeRate')
    private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralProgramme.name)
    private readonly programmeModel: Model<ReferralProgramme>,
    /*
     * The admin activity log (#2598). Every operator change to the programme
     * lands there with who, which setting, from what and to what, committed in
     * the same transaction as the setting itself. Optional only so a caller
     * built without it (unit tests) still saves exactly as before; PointModule
     * always provides it.
     */
    @Optional()
    private readonly adminActivity?: AdminActivityService,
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

  /** #5263: the stored record's `updatedAt` as an ISO string, or null. */
  private async storedUpdatedAt(): Promise<string | null> {
    const row = (await this.programmeModel.findOne().lean()) as unknown as {
      updatedAt?: unknown;
    } | null;
    const at = row?.updatedAt;
    return at instanceof Date && !Number.isNaN(at.getTime())
      ? at.toISOString()
      : null;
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
   * The reward settings as stored, before resolution. Separate from `stored()`
   * because that one is about sentences.
   *
   * A value of the wrong type is skipped rather than coerced, and the brake is
   * checked as a boolean for that reason: run through the numeric branch it
   * would never survive, so a paused programme would read as running. Every
   * skipped field falls back in `resolveInviterRewardSettings`.
   */
  private async storedReward(): Promise<Partial<InviterRewardSettings>> {
    const row = (await this.programmeModel
      .findOne()
      .lean()) as unknown as Record<string, unknown> | null;
    if (!row) return {};
    const out: Record<string, unknown> = {};
    for (const field of REFERRAL_REWARD_FIELDS) {
      const value = row[field];
      if (REFERRAL_REWARD_BOOLEAN_FIELDS.has(field)) {
        if (typeof value === 'boolean') out[field] = value;
        continue;
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[field] = value;
      }
    }
    /*
     * Carried separately, on purpose. The loop above walks the fields an
     * OPERATOR may type, and the start line is not one of them — it is a
     * record of something that happened. Adding it to that list would put it
     * in a text box and let somebody move a line that decides which purchases
     * were ever eligible.
     */
    const startedAt = readStoredDate(row.inviter_bonus_started_at);
    if (startedAt) out.inviter_bonus_started_at = startedAt;
    const periodFrom = readStoredDate(row.bonus_period_starts_at);
    if (periodFrom) out.bonus_period_starts_at = periodFrom;
    const periodTo = readStoredDate(row.bonus_period_ends_at);
    if (periodTo) out.bonus_period_ends_at = periodTo;
    for (const field of [
      'bonus_period_max_conversions',
      'bonus_period_max_cap',
    ] as const) {
      const value = row[field];
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[field] = value;
      }
    }
    return out as Partial<InviterRewardSettings>;
  }

  /** The campaign's stored fields, before resolution. */
  private async storedCampaign(): Promise<Record<string, unknown>> {
    const row = (await this.programmeModel
      .findOne()
      .lean()) as unknown as Record<string, unknown> | null;
    if (!row) return {};
    const out: Record<string, unknown> = {};
    for (const field of REFERRAL_CAMPAIGN_FIELDS) {
      const value = row[field];
      if (REFERRAL_CAMPAIGN_DATE_FIELDS.has(field)) {
        const parsed = readStoredDate(value);
        if (parsed) out[field] = parsed;
        continue;
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        out[field] = value;
      }
    }
    return out;
  }

  /**
   * Draw the programme's start line if it has never been drawn, and report it.
   *
   * The admin Referral bonus switch (#3101) is what arms the programme, and a
   * save that turns it on calls this straight away, so the save IS the moment
   * an operator switches the programme on — the line the owner asked for. Boot
   * and the nightly run call it too, which covers a switch turned on by a
   * write that did not come through the save path.
   *
   * NEVER THROWS. This runs during startup, and a programme that cannot record
   * its own start line must not stop the application from serving.
   */
  async ensureStartLine(now: Date): Promise<Date | null> {
    try {
      const settings = await this.rewardSettings();
      const current = settings.inviter_bonus_started_at;
      const stamp = planStartLineStamp({
        enabled: settings.referral_bonus_enabled,
        storedStartedAt: current,
        now,
      });
      if (!stamp) return current;

      /*
       * TWO WRITES, AND NEITHER OF THEM CAN LEAVE A SECOND DOCUMENT.
       *
       * The obvious single write — upsert on `{ inviter_bonus_started_at:
       * null }` — is the bug this replaced. That filter matches a field that is
       * null OR missing, so the moment any process writes the line it matches
       * nothing at all, and `upsert: true` turns "nothing matched" into an
       * INSERT: the loser of the race creates a SECOND settings document
       * holding only a start line. This collection is a singleton and every
       * read in this service takes the first document it finds, so a duplicate
       * can serve the inviter's percentage from one record and the start line
       * from another. It is not a theoretical race either: `onModuleInit` runs
       * in both gogocash-api and gogocash-worker (worker.ts boots this same
       * AppModule), they redeploy together, and production's collection is
       * empty — so both processes find nothing and both insert.
       *
       * First, make sure the one document exists and carries the singleton key.
       * The filter is `{}` because that matches whatever is already there,
       * including a document written before the key existed, which is how such
       * a document acquires one without a migration. A genuine tie — both
       * processes seeing an empty collection — is settled by the unique index
       * on that key: the loser's insert comes back E11000, which says the other
       * process created the document we were about to, so there is nothing left
       * to do but read it. Same idiom as the audit write in
       * referral-bonus-writer.ts, where E11000 means a successful replay.
       */
      await this.ensureSingletonDocument();

      /*
       * Then draw the line with NO upsert. An update that cannot insert cannot
       * duplicate, whatever it matches or fails to match; and the null filter
       * still refuses to move a line that another process already drew.
       */
      await this.programmeModel.updateOne(
        { inviter_bonus_started_at: null },
        { $set: { inviter_bonus_started_at: stamp } },
      );

      /*
       * Report what the database now holds rather than what this process
       * intended. When two boots race, one of them drew the line and the other
       * matched nothing, and the loser must not tell its caller — or its log —
       * a moment that was never stored.
       */
      const drawn = (await this.rewardSettings()).inviter_bonus_started_at;
      if (drawn) {
        this.logger.log(
          `Referral programme start line drawn at ${drawn.toISOString()}. ` +
            'Only purchases approved from this moment on can pay an inviter.',
        );
      }
      return drawn;
    } catch (error) {
      this.logger.error(
        'Could not read or draw the referral programme start line.',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  /**
   * The one settings document, keyed, whichever process gets there first.
   * See the two-write note in `ensureStartLine`: the filter is `{}` and a
   * lost insert race (E11000) means the other process created it.
   */
  private async ensureSingletonDocument(): Promise<void> {
    try {
      await this.programmeModel.updateOne(
        {},
        { $set: { singleton_key: REFERRAL_PROGRAMME_SINGLETON_KEY } },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
  }

  /**
   * #2586 — draw the REFERRAL_V2_ENABLED start line if it has never been drawn.
   *
   * Friends who joined before this moment stay on the old referral rules
   * (owner decision 5); the quest engine reads the line through
   * REFERRAL_V2_START_LINE_PROVIDER. Same rules as the bonus line above: drawn
   * only while the switch is on, never moved once drawn, two writes so two
   * boots cannot leave two documents, and NEVER THROWS — a line that cannot be
   * written leaves every friend on the old rules until the next boot or
   * nightly run, which is the behaviour with the switch off.
   *
   * Switching the rules off and on again keeps the original line, so a friend
   * who joined while they were off is judged by the approved rules once they
   * are back on.
   */
  async ensureReferralV2StartLine(now: Date): Promise<Date | null> {
    try {
      const readLine = async () =>
        readStoredDate(
          (
            (await this.programmeModel.findOne().lean()) as {
              referral_v2_started_at?: unknown;
            } | null
          )?.referral_v2_started_at,
        );
      const current = await readLine();
      const stamp = planStartLineStamp({
        enabled: isReferralV2Enabled(),
        storedStartedAt: current,
        now,
      });
      if (!stamp) return current;

      await this.ensureSingletonDocument();
      await this.programmeModel.updateOne(
        { referral_v2_started_at: null },
        { $set: { referral_v2_started_at: stamp } },
      );

      const drawn = await readLine();
      if (drawn) {
        this.logger.log(
          `Referral v2 start line drawn at ${drawn.toISOString()}. ` +
            'Only friends who join from this moment on earn under the approved rules.',
        );
      }
      return drawn;
    } catch (error) {
      this.logger.error(
        'Could not read or draw the referral v2 start line.',
        error instanceof Error ? error.stack : String(error),
      );
      return null;
    }
  }

  async onModuleInit(): Promise<void> {
    const now = new Date();
    await this.ensureStartLine(now);
    await this.ensureReferralV2StartLine(now);
  }

  /**
   * The settings the payout engine runs on.
   *
   * The rate falls back to the fee singleton before the built-in default, so
   * an environment that set `FeeRate.referral_bonus_percent` and has not
   * touched this page keeps paying exactly what it paid yesterday.
   */
  async rewardSettings(): Promise<InviterRewardSettings> {
    const [stored, feePercent] = await Promise.all([
      this.storedReward(),
      this.percent(),
    ]);
    // Spread the stored record rather than naming fields: listing them here
    // meant a newly added setting was stored, validated and then silently
    // dropped on the way to the engine. The rate keeps its own line because it
    // alone falls back to the fee singleton before the shipped default.
    return resolveInviterRewardSettings({
      ...stored,
      inviter_reward_percent: stored.inviter_reward_percent ?? feePercent,
    });
  }

  /**
   * What the customer app reads. Overrides only — every line also ships inside
   * the app, and anything withheld here simply leaves that sentence standing.
   */
  async getForApp(): Promise<ReferralProgrammeForApp> {
    const [reward, stored] = await Promise.all([
      this.rewardSettings(),
      this.stored(),
    ]);
    /*
     * The card quotes the rate the ENGINE will pay, not the fee singleton it
     * used to live on. Quoting the old field once this page is set would put a
     * number on the referral screen that nobody is paying.
     */
    return {
      referral_bonus_percent: reward.inviter_reward_percent,
      inviter_max_conversions: reward.inviter_max_conversions,
      friend_purchase_window_days: reward.friend_purchase_window_days,
      referral_bonus_enabled: reward.referral_bonus_enabled,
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
    const updatedAt = await this.storedUpdatedAt();
    const [reward, copy] = await Promise.all([
      this.rewardSettings(),
      this.stored(),
    ]);
    return {
      referral_bonus_percent: reward.inviter_reward_percent,
      copy,
      reward: {
        ...reward,
        // #5239: written in Bangkok time, so the date part is the Bangkok day
        // the operator typed, never the UTC one.
        bonus_period_starts_at: bonusPeriodDateForAdmin(
          reward.bonus_period_starts_at,
        ),
        bonus_period_ends_at: bonusPeriodDateForAdmin(
          reward.bonus_period_ends_at,
        ),
      },
      errors: validateReferralProgrammeCopy(copy),
      updated_at: updatedAt,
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
    input: ReferralProgrammeSaveInput,
    actorInput: string | AdminActor,
  ): Promise<ReferralProgrammeForAdmin> {
    const actor: AdminActor =
      typeof actorInput === 'string'
        ? { id: actorInput, label: actorInput }
        : actorInput;
    const updatedBy = actor?.label;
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

    const loadedVersion = loadedVersionOf(input);

    if (holdSentWithOtherSettings(input)) {
      throw new BadRequestException({
        message: HOLD_SAVED_ALONE_MESSAGE,
        errors: [
          {
            field: 'referral_bonus_paused',
            reason:
              'Pausing or resuming payouts is saved on its own, so a form opened before a pause cannot release it by saving other settings.',
          },
        ],
      });
    }

    if (holdReasonSentWithoutHold(input)) {
      throw new BadRequestException({
        message: ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE,
        errors: [
          {
            field: 'hold_reason',
            reason:
              'A reason describes a pause or a resume, so it is saved only with one.',
          },
        ],
      });
    }

    /*
     * A hold saved alone (the check above refuses it beside anything but its
     * reason, #3960) is not judged on the stored wording or numbers: a rule
     * that tightened after they were saved must never block the emergency
     * brake (#5241 review M1).
     * The period is judged only when a save carries it, and the write below
     * names only what a save carries, so a hold moves the hold and nothing
     * else.
     */
    const holdOnly = typeof input?.referral_bonus_paused === 'boolean';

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
    if (errors.length && !holdOnly) {
      throw new BadRequestException({
        message: 'The referral card wording was not saved.',
        errors,
      });
    }

    /*
     * #5239 (review round 2): the settings this save carries, each with the
     * value it takes. Only these, the copy above and who saved it are written;
     * the merged records below are for judging the save and for the trail.
     */
    const carried: Record<string, unknown> = {};

    /*
     * The numbers, judged the same way as the sentences: against the record the
     * save would LEAVE, so a caller sending one field cannot land a combination
     * nobody would have saved deliberately.
     */
    /*
     * ONLY NUMBERS SOMEBODY ACTUALLY SET.
     *
     * This endpoint serves two admin pages, and one of them — the Referral
     * programme wording page — sends sentences and no numbers at all. Writing
     * the whole triple regardless made that page a money-mutating call: on a
     * record holding only copy, fixing one sentence stamped the built-in 15%
     * over a fee row that said 10, and from then on the record shadowed the Fee
     * screen entirely.
     *
     * So a field absent from BOTH the request and the record stays absent, and
     * the engine goes on resolving it the way it did before this record
     * existed. That is also what keeps "introducing the record changes nobody's
     * payout" true after the first wording save, not just on day one.
     */
    const currentReward = await this.storedReward();
    const mergedReward: Partial<InviterRewardSettings> = { ...currentReward };
    const mergedRewardFields = mergedReward as Record<string, unknown>;
    for (const field of REFERRAL_REWARD_FIELDS) {
      const value = input[field];
      // The switches are booleans and must be taken as booleans. Through the
      // numeric branch they would never be stored, so flipping one would
      // appear to save and change nothing.
      if (REFERRAL_REWARD_BOOLEAN_FIELDS.has(field)) {
        if (typeof value === 'boolean') {
          mergedRewardFields[field] = value;
          carried[field] = value;
        }
        continue;
      }
      if (typeof value === 'number') {
        mergedRewardFields[field] = value;
        carried[field] = value;
      }
    }
    // Judged on the record the save would LEAVE, but only over the fields it
    // would actually hold — an absent one is answered by the fallback chain,
    // not by a rejection.
    const rewardErrors = validateInviterRewardPatch(mergedReward);
    if (rewardErrors.length && !holdOnly) {
      throw new BadRequestException({
        message: 'The inviter reward was not saved.',
        errors: rewardErrors,
      });
    }

    /*
     * The campaign, judged on the record the save would leave, like everything
     * above it. A null clears — that is how an operator switches a campaign
     * off — and an unreadable date is refused rather than stored as an Invalid
     * Date, which compares false against every purchase and would make the
     * campaign silently apply to nobody.
     */
    const currentCampaign = await this.storedCampaign();
    const mergedCampaign: Record<string, unknown> = { ...currentCampaign };
    const clearedCampaign: string[] = [];
    const campaignErrors: ReferralCopyError[] = [];

    for (const field of REFERRAL_CAMPAIGN_FIELDS) {
      if ((input as Record<string, unknown>)[field] === undefined) continue;
      const value = (input as Record<string, unknown>)[field];
      if (value === null || value === '') {
        delete mergedCampaign[field];
        clearedCampaign.push(field);
        continue;
      }
      if (REFERRAL_CAMPAIGN_DATE_FIELDS.has(field)) {
        // #5239: a date alone is a whole Bangkok day: the start at 00:00 and
        // the end at 23:59:59.999 Bangkok time, because the engine compares
        // both ends inclusively. A date-time with its zone is kept exactly.
        const parsed =
          field === 'bonus_period_starts_at'
            ? bonusPeriodStartsAt(value)
            : bonusPeriodEndsAt(value);
        if (!parsed) {
          campaignErrors.push({
            field,
            reason: 'That is not a date this page can read.',
          });
          continue;
        }
        mergedCampaign[field] = parsed;
        carried[field] = parsed;
        continue;
      }
      if (typeof value === 'number') {
        mergedCampaign[field] = value;
        carried[field] = value;
      }
    }

    /*
     * #5239 (review B): the period is judged only when this save carries one of
     * its fields. A save with none (a Pause, a rules save) is never refused by a
     * stored period that a racing save left half or inverted, so the payouts
     * hold can always be saved.
     */
    const carriesPeriod = REFERRAL_CAMPAIGN_FIELDS.some(
      (field) => (input as Record<string, unknown>)[field] !== undefined,
    );
    if (carriesPeriod) {
      campaignErrors.push(
        ...validateBonusPeriodPatch(
          mergedCampaign as Partial<InviterRewardSettings>,
        ),
      );
    }
    if (campaignErrors.length) {
      throw new BadRequestException({
        // The global filter passes `message` alone to the admin, so the
        // reasons ride in it (#5239).
        message: [
          'The special bonus period was not saved.',
          ...new Set(campaignErrors.map((error) => error.reason)),
        ].join(' '),
        errors: campaignErrors,
      });
    }

    /*
     * `$unset` rather than storing "": an emptied pair is how an operator asks
     * for the app's own words back, and a stored empty string would render as a
     * blank line on the card instead.
     */
    /*
     * #5239 (review round 2): the write names ONLY the fields this save
     * carries (`trimmed` and `carried`) plus who saved it. Writing the merged
     * records back would also write every field this save did not send, as it
     * read them, so a save that read before another one committed would undo
     * it: a Pause would restore stale rules, and a rules save would bring back
     * a cleared period or switch the bonus back off. The payouts hold follows
     * the same rule; the review L2 lines below stay as an explicit guard.
     */
    const set: Record<string, unknown> = {
      ...trimmed,
      ...carried,
      updated_by: updatedBy.trim(),
    };
    const unset = [...cleared, ...clearedCampaign];
    /*
     * #5239 (review L1): the two dates are one unit. A save that carries or
     * clears either one writes both from the merged record, so two racing saves
     * can never leave half a period or an inverted pair: the stored pair is
     * always one save's validated pair. A date this save did not send is the
     * stored instant itself, never a re-parsed day, so its zone is kept.
     */
    const periodDates = [
      'bonus_period_starts_at',
      'bonus_period_ends_at',
    ] as const;
    const carriesEitherDate = periodDates.some(
      (field) => (input as Record<string, unknown>)[field] !== undefined,
    );
    if (carriesEitherDate) {
      for (const field of periodDates) {
        const at = mergedCampaign[field];
        if (at instanceof Date) set[field] = at;
        else if (!unset.includes(field)) unset.push(field);
      }
    }
    /*
     * #5239: Mongo refuses an update that names one path in both `$set` and
     * `$unset` ("would create a conflict"). `set` and `unset` never share a
     * field now; this line keeps it so.
     */
    for (const field of unset) delete set[field];
    /*
     * #5239 (review L2): `mergedReward` carries the hold as this save read it.
     * A Pause that committed after that read would be written back and the
     * pause released, so the hold is written only when this save sends a
     * boolean for it. A null or absent hold is not sent, as the merge above
     * reads it.
     */
    if (typeof input.referral_bonus_paused !== 'boolean') {
      delete set.referral_bonus_paused;
    }
    const update: Record<string, unknown> = { $set: set };
    if (unset.length) {
      update.$unset = Object.fromEntries(unset.map((f) => [f, '']));
    }

    /*
     * THE TRAIL (#2598). Each field this save would move, from the value the
     * engine was running on to the value it will run on. "From" is the
     * RESOLVED value, not the stored one: before an operator first sets the
     * ceiling nothing is stored, and the honest answer to "what was it?" is the
     * shipped default the engine was paying on, not "nothing".
     */
    const resolvedBefore = resolveInviterRewardSettings({
      ...currentReward,
      inviter_reward_percent:
        currentReward.inviter_reward_percent ?? (await this.percent()),
    }) as unknown as Record<string, unknown>;
    const changes: ReferralProgrammeChange[] = [];
    for (const field of REFERRAL_REWARD_FIELDS) {
      /*
       * A hold saved alone writes only the hold, and its change is worked out
       * inside the transaction from the value its own write replaced (review
       * F1, `writeWithAudit`), never from the read above, which a racing save
       * can make stale.
       */
      if (holdOnly) continue;
      const from = resolvedBefore[field];
      const to = mergedRewardFields[field] ?? from;
      if (to !== from) changes.push({ field, from, to });
    }
    for (const field of REFERRAL_CAMPAIGN_FIELDS) {
      const from = auditValue(currentCampaign[field]);
      const to = auditValue(mergedCampaign[field]);
      if (to !== from) changes.push({ field, from, to });
    }
    for (const field of REFERRAL_COPY_FIELDS) {
      const from = current[field] ?? null;
      const to = merged[field] ?? null;
      if (to !== from) changes.push({ field, from, to });
    }

    const hold: HoldSave | null = holdOnly
      ? {
          to: input.referral_bonus_paused as boolean,
          reason: holdReasonOf(input),
        }
      : null;
    await this.writeWithAudit(
      update,
      changes,
      { ...actor, label: updatedBy.trim() },
      hold,
      loadedVersion,
    );
    /*
     * #3101 — the switch lives in this record now, so no restart follows a
     * change to it. The first save that turns it on draws the programme's
     * start line at once; any later save finds the line drawn and leaves it.
     * Never throws, so a line that cannot be drawn here is drawn on the next
     * boot or nightly run instead of failing a save that already committed.
     */
    if (mergedRewardFields.referral_bonus_enabled === true) {
      await this.ensureStartLine(new Date());
    }
    return this.getForAdmin();
  }

  /**
   * The setting and its audit record, together or not at all.
   *
   * With the activity log wired (always, in PointModule) both writes share one
   * transaction: an audit failure aborts the setting change and surfaces as an
   * error, so an operator is never told a money setting saved when its record
   * was lost. A save that changes nothing writes no record, so re-sending the
   * same form writes nothing new. The one exception is a Pause or Resume with
   * a reason (below), which records its reason even when the hold does not
   * move, so every send of it adds a row; the route's rate limit (10 a minute
   * per client, `PointController.saveReferralProgramme`) is what stops a loop
   * from flooding the trail.
   *
   * The payouts hold (`hold`, a Pause or Resume saved alone) is written with
   * `findOneAndUpdate` and `returnDocument: 'before'` inside the transaction,
   * and its change is worked out from the value that write replaced (review
   * F1, as #4962 did for Top brands). A save that read the hold before another
   * operator's Pause or Resume committed still records the flip it really
   * made, so the last row always says what payouts are doing and who set it.
   * #3960 item 3: page 44's reason rides on that row as `hold_reason`, the key
   * and path page 71's close and pause reasons use, so the activity page shows
   * it with no renderer of its own; it is never stored, so it has no "from". A
   * hold that does not move writes no row, unless it carries a reason: then a
   * reason-only row, as page 71 writes `hold_reason_changed` (review F2).
   */
  private async writeWithAudit(
    update: Record<string, unknown>,
    changes: ReferralProgrammeChange[],
    actor: AdminActor,
    hold: HoldSave | null = null,
    loadedVersion?: Date,
  ): Promise<void> {
    /*
     * #5263: with a version, the write matches on it and never upserts, so a
     * record another save changed (or created) since the page read it is not
     * written and the save is refused with 409. The compare and the write are
     * one operation, so two saves holding the same version cannot both land.
     * Without a version the filter is empty and the write upserts, as before.
     */
    const filter: Record<string, unknown> = loadedVersion
      ? { updatedAt: loadedVersion }
      : {};
    const writeOptions = { upsert: !loadedVersion };
    const startSession = (
      this.programmeModel as unknown as {
        db?: { startSession?: () => Promise<ClientSession> };
      }
    ).db?.startSession;
    if (!this.adminActivity || typeof startSession !== 'function') {
      const result = await this.programmeModel.updateOne(
        filter,
        update,
        writeOptions,
      );
      if (loadedVersion && result?.matchedCount === 0) {
        throw referralProgrammeChanged();
      }
      return;
    }

    const session = await startSession.call(
      (this.programmeModel as unknown as { db: unknown }).db,
    );
    try {
      await session.withTransaction(async () => {
        // Built afresh on each attempt: withTransaction reruns this on a
        // transient error, and the hold's before value can differ by then.
        const rowChanges = [...changes];
        const clauses: string[] = [];
        if (hold) {
          const before = (await this.programmeModel
            .findOneAndUpdate(filter, update, {
              ...writeOptions,
              session,
              returnDocument: 'before',
            })
            .lean()) as { referral_bonus_paused?: unknown } | null;
          // No match with a version sent: nothing was written, no row follows.
          if (loadedVersion && !before) throw referralProgrammeChanged();
          // Resolved as the engine reads it: anything but true is running.
          const was = before?.referral_bonus_paused === true;
          if (was !== hold.to) {
            rowChanges.push({
              field: 'referral_bonus_paused',
              from: was,
              to: hold.to,
            });
          } else if (hold.reason !== null) {
            clauses.push(`referral_bonus_paused stays ${String(was)}`);
          }
          if (hold.reason !== null) {
            rowChanges.push({
              field: 'hold_reason',
              from: null,
              to: hold.reason,
            });
          }
        } else {
          const result = await this.programmeModel.updateOne(filter, update, {
            ...writeOptions,
            session,
          });
          if (loadedVersion && result?.matchedCount === 0) {
            throw referralProgrammeChanged();
          }
        }
        if (!rowChanges.length) return;
        clauses.push(...rowChanges.map(summaryClause));
        await this.adminActivity!.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'referral_programme.updated',
            entity_type: 'referral_programme',
            entity_id: REFERRAL_PROGRAMME_SINGLETON_KEY,
            summary: `Referral programme: ${clauses.join('; ')}`,
            metadata: { changes: rowChanges },
            occurred_at: new Date(),
          },
          session,
        );
      });
    } finally {
      await session.endSession();
    }
  }
}

/** One field an operator moved, as the audit log records it. */
export interface ReferralProgrammeChange {
  field: string;
  from: unknown;
  to: unknown;
}

/**
 * Dates as ISO strings so the log compares and reads the same everywhere,
 * written in Bangkok time so a period's day reads as the day typed (#5239).
 */
function auditValue(value: unknown): unknown {
  if (value instanceof Date) return bonusPeriodDateForAdmin(value);
  return value ?? null;
}
