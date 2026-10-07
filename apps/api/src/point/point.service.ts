import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { CreatePointDto } from './dto/create-point.dto';
import { UpdatePointDto } from './dto/update-point.dto';
import { InjectModel } from '@nestjs/mongoose';
import { User } from 'src/user/schemas/user.schema';
import { Model, Types } from 'mongoose';
import { Point } from './schemas/point.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Brand } from 'src/brand/schemas/brand.schema';
import {
  loadLinkedBrandNames,
  withCustomerOfferName,
} from 'src/offer/customer-offer-names';
import { AnalyticsService } from 'src/analytics/analytics.service';
import type { PointsGrantedSource } from '@gogocash/analytics-schema';
import { Quest } from './schemas/quest.schema';
import { SocialReward } from './schemas/social-reward.schema';
import { ReferralPayout } from './schemas/referral-payout.schema';
import { approvedConversionStatusMongoMatchUserScoped } from 'src/common/conversion-status';
import {
  notASyntheticPayoutFilter,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';
import {
  summariseReferralFriends,
  type ReferralFriendSummary,
} from './referral-invite-summary';
import {
  assertSamePointLedgerEffect,
  pointLedgerKeyFilter,
} from './point-ledger-idempotency';
import {
  ADMIN_POINT_GRANT_CONVERSION_ID,
  ADMIN_POINT_RECIPIENT_MATCH_LIMIT,
  adminPointLedgerKey,
  adminPointRecipientLookup,
  isPointLedgerDuplicateKeyError,
  normalizeAdminPointGrant,
  requireAdminPointRequestKey,
} from './admin-point-grant';
import {
  normalizeClaimEmail,
  normalizeThaiPhone,
} from 'src/user/mycashback-claim';
import {
  legacyQuestPayoutConfigChecksum,
  legacySocialRewardAllowlist,
} from 'src/tasks/legacy-reward-manifest';
import { legacySocialPayoutKey } from 'src/tasks/legacy-reward-identity';
import { activeQuestFilter } from './quest-active-filter';
import { QuestProvisionalScoreReadService } from 'src/quest-provisional-score/quest-provisional-score.read.service';
import { QuestProvisionalScoreService } from 'src/quest-provisional-score/quest-provisional-score.service';
import { PUBLIC_QUEST_FIELDS } from './quest-public-fields';
import { orderLiveQuests } from './quest-live-list';
import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  HQ_ACCESS,
  assertMintingIsHq,
  isEmptyCountryAssignment,
  mergeMarketScope,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import {
  withCanonicalQuestTasks,
  withEffectiveQuestStatus,
} from './quest-service-shared';
const PUBLIC_QUEST_TASK_FIELDS = [
  'task_key',
  'task_type',
  'offer',
  'offer_id',
  'merchant_id',
  'extra_point',
  'points',
  'completion_rule',
  'spend_scope',
  'target_thb_minor',
  'sort_order',
  'enabled',
  'wording',
  'wording_en',
  'wording_th',
] as const;

const PUBLIC_QUEST_TASK_OFFER_FIELDS = [
  '_id',
  'offer_id',
  'merchant_id',
  'offer_name',
  'offer_name_display',
  'logo',
  'logo_circle',
  'logo_mobile',
  'logo_desktop',
  'disabled',
  'status',
  'extra_point',
] as const;

/**
 * Customer `GET /point/get-quest-open` populate. Same display fields as the
 * response allowlist, plus `brand_id` so the shop can be named after its
 * Brand. Admin reads keep `QUEST_TASK_OFFER_SELECT` (including `tracking_link`
 * / `preview_url`). #3130 — this public path must not load a raw partner link.
 */
const PUBLIC_QUEST_TASK_OFFER_SELECT = `${PUBLIC_QUEST_TASK_OFFER_FIELDS.filter(
  (field) => field !== '_id',
).join(' ')} brand_id`;

/**
 * The friend a referral row is about.
 *
 * `referral_id` arrives either populated (an object with `_id`) or as a bare id,
 * depending on which half of the list the row came from. Read in one place so
 * the credited rows, the synthetic joined rows and the per-friend summary all
 * agree on what a friend's key is — they did not before, and a mismatch here
 * silently drops a row's purchase data.
 */
interface ReferralPointish {
  referral_id?: unknown;
}

/**
 * A plain, spreadable view of a referral row.
 *
 * `credited` comes back hydrated from Mongoose, but the same shape arrives as a
 * plain object from `.lean()` and from tests. Spreading a Mongoose document
 * copies its internals rather than its fields, and calling `toObject()` on a
 * plain object throws — so decide per row instead of assuming either.
 */
function plainRow(row: unknown): Record<string, unknown> {
  const candidate = row as { toObject?: () => Record<string, unknown> };
  return typeof candidate?.toObject === 'function'
    ? candidate.toObject()
    : { ...(row as Record<string, unknown>) };
}

function refereeIdOf(row: ReferralPointish): string {
  const referred = row.referral_id;
  const value =
    referred && typeof referred === 'object' && '_id' in referred
      ? (referred as { _id?: unknown })._id
      : referred;
  return value ? String(value) : '';
}

@Injectable()
export class PointService {
  private readonly logger = new Logger(PointService.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Point.name) private pointModel: Model<Point>,
    @InjectModel(Conversion.name) private conversionModel: Model<Conversion>,
    private readonly analytics: AnalyticsService,
    @InjectModel(Quest.name) private questModel: Model<Quest>,
    @InjectModel(SocialReward.name)
    private socialRewardModel: Model<SocialReward>,
    // Audit record for admin point grants (adminCreatePoint).
    private readonly adminActivity: AdminActivityService,
    @InjectModel(ReferralPayout.name)
    private referralPayoutModel: Model<ReferralPayout>,
    @Optional()
    private readonly questProvisionalScore?: QuestProvisionalScoreReadService,
    @Optional()
    private readonly questProvisionalScoreEngine?: QuestProvisionalScoreService,
    // #2839 — names quest shops after their linked Brand. Optional so wiring
    // without it still boots (names are then only stripped of programme
    // text); point.module.spec asserts PointModule registers it.
    @Optional()
    @InjectModel(Brand.name)
    private readonly brandModel?: Model<Brand>,
  ) {}

  private publicQuestRecord(
    quest: Record<string, any>,
    options: { canonicalize?: boolean } = {},
  ) {
    const canonical = options.canonicalize
      ? withCanonicalQuestTasks(quest)
      : quest;
    const publicQuest = Object.fromEntries(
      PUBLIC_QUEST_FIELDS.filter((field) => field in canonical).map((field) => [
        field,
        canonical[field],
      ]),
    ) as Record<string, any>;
    if (Array.isArray(canonical.tasks)) {
      publicQuest.tasks = canonical.tasks.map((task: Record<string, any>) => {
        const publicTask = Object.fromEntries(
          PUBLIC_QUEST_TASK_FIELDS.filter((field) => field in task).map(
            (field) => [field, task[field]],
          ),
        ) as Record<string, any>;
        if (task.offer && typeof task.offer === 'object') {
          publicTask.offer = Object.fromEntries(
            PUBLIC_QUEST_TASK_OFFER_FIELDS.filter(
              (field) => field in task.offer,
            ).map((field) => [field, task.offer[field]]),
          );
        }
        return publicTask;
      });
    }
    const scoring = this.questProvisionalScore?.publicMetadata(canonical);
    if (scoring) publicQuest.scoring = scoring;
    return withEffectiveQuestStatus(publicQuest);
  }

  private assertLegacyPayoutConfigChecksum(quest: Record<string, any>) {
    const expected = String(quest.legacy_payout_config_checksum ?? '');
    if (
      !/^[a-f0-9]{64}$/.test(expected) ||
      legacyQuestPayoutConfigChecksum({ ...quest, _id: quest._id }) !== expected
    ) {
      throw new ConflictException(
        'Legacy quest reward configuration changed after reconciliation',
      );
    }
    return expected;
  }

  async addPointsToUser(
    userId: string,
    points: number,
    conversion_id: number,
    action?: string,
    idempotencyKey?: string,
    // `points_granted.source`: which grant path credited the points. Only the
    // analytics label; the ledger row is identical. Omitted keeps the
    // historical `conversion_approval`.
    analyticsSource: PointsGrantedSource = 'conversion_approval',
  ): Promise<Point> {
    const resolvedAction = action || 'purchase';
    const emitPointsGranted = async () => {
      await this.analytics.capture(
        'points_granted',
        {
          userId,
          distinctId: userId,
          platform: 'api',
        },
        {
          points,
          reason: resolvedAction,
          source: analyticsSource,
        },
      );
    };

    if (idempotencyKey !== undefined) {
      const key = idempotencyKey.trim();
      if (!key || key.length > 512) {
        throw new BadRequestException(
          'idempotencyKey must be a nonempty string',
        );
      }
      const pointEntry = {
        user_id: new Types.ObjectId(userId),
        point: points,
        conversion_id,
        type: 'add',
        action: resolvedAction,
        idempotency_key: key,
      };
      try {
        // includeResultMetadata so we can tell a fresh upsert insert from an
        // idempotent replay — points_granted must fire only on insert.
        const rawResult = (await this.pointModel
          .findOneAndUpdate(
            pointLedgerKeyFilter(key),
            { $setOnInsert: pointEntry },
            {
              upsert: true,
              returnDocument: 'after',
              setDefaultsOnInsert: true,
              includeResultMetadata: true,
            },
          )
          .exec()) as {
          value: Point | null;
          upsertedId?: unknown;
          lastErrorObject?: { upserted?: unknown };
        };
        const durable = assertSamePointLedgerEffect(
          rawResult.value,
          pointEntry,
        );
        const upsertedId =
          rawResult.upsertedId ?? rawResult.lastErrorObject?.upserted;
        if (upsertedId != null) {
          await emitPointsGranted();
        }
        await this.refreshQuestProjectionForPoint(durable);
        return durable;
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
        // Unique-key race: another writer already inserted. Treat as replay —
        // the winner emits; we must not double-fire analytics.
        const winner = await this.pointModel
          .findOne(pointLedgerKeyFilter(key))
          .exec();
        if (winner) {
          const durable = assertSamePointLedgerEffect(winner, pointEntry);
          await this.refreshQuestProjectionForPoint(durable);
          return durable;
        }
        throw error;
      }
    }

    const pointDup = await this.pointModel
      .findOne({
        user_id: new Types.ObjectId(userId),
        conversion_id,
        type: 'add',
        action: resolvedAction,
      })
      .exec();
    // console.log('pointDup', pointDup);

    if (!pointDup) {
      const pointEntry = new this.pointModel({
        user_id: new Types.ObjectId(userId),
        point: points,
        conversion_id,
        type: 'add',
        action: resolvedAction,
      });
      const savedPoint = await pointEntry.save();
      await emitPointsGranted();
      await this.refreshQuestProjectionForPoint(savedPoint);
      return savedPoint;
    }

    // Idempotent: a grant for this (user, conversion, action) tuple already
    // exists. Return the existing Point so the Promise<Point> contract holds
    // (it previously fell through to undefined) and a retried conversion
    // approval resolves to the same record instead of double-paying.
    await this.refreshQuestProjectionForPoint(pointDup);
    return pointDup;
  }

  /**
   * Grant points to one member on an operator's authority (MONEY).
   *
   * Replaces a Next.js mock that reported success and wrote nothing. Four
   * safety decisions, each pinned by a test in admin-create-point.spec:
   *
   *  1. RECIPIENT. The form collects "email or mobile", so this resolves both —
   *     but only through exact, indexed `$in` lookups over the stored spellings,
   *     re-compared in memory afterwards. Zero exact matches is a refusal and
   *     so is more than one: `user.schema.ts` records why guessing is unsafe
   *     (a recycled Thai mobile silently re-targets whose balance moves).
   *  2. WHOLE UNITS. A point has no minor unit and the balance is an unrounded
   *     `sum(add) - sum(remove)` aggregation, so a fractional grant is refused
   *     rather than accumulating float error across a member's history.
   *  3. IDEMPOTENCY. Neither caller sends an Idempotency-Key, so the ledger key
   *     is derived from the effect (recipient + label + amount) and the partial
   *     unique index on `points.idempotency_key` is the fence. A repeat is
   *     reported as a CONFLICT naming the earlier grant — never as a second
   *     credit and never as a silent replay reporting success, which is exactly
   *     the mock behaviour this route removes. A client that supplies a key
   *     gets true replay semantics instead.
   *  4. AUDIT. The ledger row and its activity record commit in one
   *     transaction, so a privileged credit cannot exist without its forensic
   *     record.
   *
   * Deliberately does NOT reuse `addPointsToUser`: that writer is not
   * session-aware, so the audit append could not be atomic with the credit.
   * Its quest-projection refresh is also irrelevant here — it only fires for
   * `referral` and `reward_quest_social:*`, and grants are namespaced away
   * from both.
   */
  async adminCreatePoint(
    input: { point_name?: unknown; point_amount?: unknown; user?: unknown },
    actor: AdminActor,
    requestKeyRaw?: unknown,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const command = normalizeAdminPointGrant(input);
    const requestKey = requireAdminPointRequestKey(requestKeyRaw);
    assertMintingIsHq(access);
    const recipientId = await this.resolveAdminPointRecipient(
      command.recipient,
    );
    const idempotencyKey = adminPointLedgerKey({
      userId: recipientId,
      action: command.action,
      points: command.points,
      requestKey,
    });
    const ledgerEffect = {
      user_id: new Types.ObjectId(recipientId),
      conversion_id: ADMIN_POINT_GRANT_CONVERSION_ID,
      point: command.points,
      type: 'add',
      action: command.action,
      idempotency_key: idempotencyKey,
    };

    const session = await this.pointModel.db.startSession();
    let granted: Record<string, unknown> | undefined;
    let replayed = false;
    try {
      try {
        await session.withTransaction(async () => {
          const existing = await this.pointModel
            .findOne(pointLedgerKeyFilter(idempotencyKey))
            .session(session)
            .exec();
          if (existing) {
            granted = this.acceptExistingAdminPointGrant(
              existing,
              ledgerEffect,
              requestKey,
            );
            replayed = true;
            return;
          }

          const [created] = await this.pointModel.create([ledgerEffect], {
            session,
          });
          granted = created as unknown as Record<string, unknown>;
          await this.adminActivity.appendRequired(
            {
              actor_type: 'admin',
              actor_id: actor.id,
              actor_label: actor.label,
              action: 'point.admin_granted',
              entity_type: 'point',
              entity_id: String(granted._id),
              summary: `Granted ${command.points} points (${command.pointName})`,
              metadata: {
                user_id: recipientId,
                points: command.points,
                point_name: command.pointName,
                ledger_action: command.action,
                idempotency_mode: requestKey ? 'request_key' : 'effect',
              },
            },
            session,
          );
        });
      } catch (error) {
        if (!isPointLedgerDuplicateKeyError(error)) throw error;
        // Unique-key race: a concurrent identical grant inserted first. The
        // winner owns the credit and the audit row; this caller must never
        // report a fresh one.
        const winner = await this.pointModel
          .findOne(pointLedgerKeyFilter(idempotencyKey))
          .exec();
        // `points` has exactly one unique index, so the collided row should
        // always be readable. If it is not, surface the driver's own error
        // rather than comparing against a missing row — same fallback as
        // addPointsToUser.
        if (!winner) throw error;
        granted = this.acceptExistingAdminPointGrant(
          winner,
          ledgerEffect,
          requestKey,
        );
        replayed = true;
      }
    } finally {
      await session.endSession();
    }

    if (!granted) {
      throw new ConflictException('The points grant was not committed.');
    }

    if (!replayed) {
      // After commit, and never allowed to fail the request: the credit and its
      // audit record are already durable, so a 500 here would only send the
      // operator into a retry that then reports a duplicate.
      try {
        await this.analytics.capture(
          'points_granted',
          {
            userId: recipientId,
            distinctId: recipientId,
            platform: 'api',
          },
          {
            points: command.points,
            reason: command.action,
            source: 'admin_grant',
          },
        );
      } catch {
        this.logger.error(
          'admin_point_grant_analytics_failed code=post_commit_capture',
        );
      }
    }

    return {
      point_id: String(granted._id),
      point_name: command.pointName,
      point: command.points,
      user_id: recipientId,
      /** True when this response replays an earlier grant rather than crediting. */
      duplicate: replayed,
    };
  }

  /**
   * A row already holds this ledger key. Either replay it or refuse.
   *
   * `assertSamePointLedgerEffect` first proves the stored row is the SAME
   * effect, so a key bound to a different amount can never be reported as this
   * caller's success. Then the mode decides: with a caller-supplied request key
   * an exact retry is a legitimate replay; without one the key encodes the
   * effect itself, so a second arrival is a duplicate grant and refusing is
   * the only honest answer.
   */
  private acceptExistingAdminPointGrant(
    existing: unknown,
    ledgerEffect: {
      user_id: Types.ObjectId;
      conversion_id: number;
      point: number;
      type: string;
      action: string;
      idempotency_key: string;
    },
    requestKey: string | undefined,
  ): Record<string, unknown> {
    const durable = assertSamePointLedgerEffect(
      existing,
      ledgerEffect,
    ) as unknown as Record<string, unknown>;
    if (!requestKey) {
      throw new ConflictException({
        message:
          'Those points were already granted to that member. Granting again ' +
          'would credit them twice. Send a distinct Idempotency-Key, or ' +
          'change the point name, if a second grant is intended.',
        point_id: String(durable?._id),
        point: durable?.point,
      });
    }
    return durable;
  }

  /**
   * Resolve the grant recipient to exactly one member id, or refuse.
   *
   * Every query asks for exact stored values so it stays indexable, and every
   * returned row is re-compared against the normalized input before it can be
   * credited. That second gate is why a query widened by a later edit can
   * produce nothing worse than a refusal.
   */
  private async resolveAdminPointRecipient(recipient: string): Promise<string> {
    const lookup = adminPointRecipientLookup(recipient);

    if (lookup.kind === 'id') {
      const byId = await this.userModel
        .findById(lookup.id)
        .select('_id')
        .lean()
        .exec();
      if (!byId) {
        throw new BadRequestException('That member does not exist.');
      }
      return String((byId as { _id: unknown })._id);
    }

    const field = lookup.kind === 'email' ? 'email' : 'mobile';
    const rows = (await this.userModel
      .find({ [field]: { $in: lookup.storedCandidates } })
      .select(`_id ${field}`)
      .limit(ADMIN_POINT_RECIPIENT_MATCH_LIMIT)
      .lean()
      .exec()) as unknown as Record<string, unknown>[] | null;

    const exact = (rows ?? []).filter((row) =>
      lookup.kind === 'email'
        ? normalizeClaimEmail(row.email) === lookup.normalized
        : normalizeThaiPhone(row.mobile) === lookup.normalized,
    );
    if (exact.length === 0) {
      throw new BadRequestException('That member does not exist.');
    }
    if (exact.length > 1) {
      throw new ConflictException({
        message:
          'That contact matches more than one member, so the recipient is ' +
          'ambiguous. Grant by member id instead.',
        matches: exact.length,
      });
    }
    return String(exact[0]._id);
  }

  private async refreshQuestProjectionForPoint(point: Point): Promise<void> {
    const row = point as Point & {
      _id?: unknown;
      action?: string;
    };
    const action = String(row.action ?? '');
    if (
      !this.questProvisionalScoreEngine ||
      (action !== 'referral' && !action.startsWith('reward_quest_social')) ||
      !row._id
    ) {
      return;
    }
    try {
      await this.questProvisionalScoreEngine.refreshPointDerivedProjection(
        row._id,
      );
    } catch {
      // The Point row is already durable and can affect legacy behavior.
      // Never roll it back because the isolated Quest projection refresh
      // failed; the leased one-minute Point scanner is the recovery path.
      this.logger.error(
        'quest_provisional_score_point_refresh_failed code=post_persist_refresh',
      );
    }
  }

  /**
   * Compensating ledger row for a payout that must be undone.
   *
   * `getPoint` computes the balance as sum(add) - sum(remove), so a reversal
   * appends rather than edits — history stays append-only and auditable. The
   * idempotency key is REQUIRED (unlike the add path, which tolerates a
   * legacy un-keyed mode): an un-keyed retry here would double-debit a user.
   */
  async removePointsFromUser(
    userId: string,
    points: number,
    conversion_id: number,
    action: string | undefined,
    idempotencyKey: string,
  ): Promise<Point> {
    const key = idempotencyKey?.trim() ?? '';
    if (!key || key.length > 512) {
      throw new BadRequestException('idempotencyKey must be a nonempty string');
    }
    if (!Number.isSafeInteger(points) || points < 0) {
      throw new BadRequestException('points must be a non-negative integer');
    }
    const resolvedAction = action || 'purchase_reversal';
    const pointEntry = {
      user_id: new Types.ObjectId(userId),
      point: points,
      conversion_id,
      type: 'remove',
      action: resolvedAction,
      idempotency_key: key,
    };
    try {
      // includeResultMetadata so we can tell a fresh upsert insert from an
      // idempotent replay — points_clawed_back must fire only on insert.
      const rawResult = (await this.pointModel
        .findOneAndUpdate(
          pointLedgerKeyFilter(key),
          { $setOnInsert: pointEntry },
          {
            upsert: true,
            returnDocument: 'after',
            setDefaultsOnInsert: true,
            includeResultMetadata: true,
          },
        )
        .exec()) as {
        value: Point | null;
        upsertedId?: unknown;
        lastErrorObject?: { upserted?: unknown };
      };
      const durable = assertSamePointLedgerEffect(rawResult.value, pointEntry);
      const upsertedId =
        rawResult.upsertedId ?? rawResult.lastErrorObject?.upserted;
      if (upsertedId != null) {
        await this.analytics.capture(
          'points_clawed_back',
          {
            userId,
            distinctId: userId,
            platform: 'api',
          },
          {
            points,
            reason: resolvedAction,
            source: 'conversion_reversal',
          },
        );
      }
      return durable;
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      // Unique-key race: another writer already inserted. Treat as replay —
      // the winner emits; we must not double-fire analytics.
      const winner = await this.pointModel
        .findOne(pointLedgerKeyFilter(key))
        .exec();
      if (winner) return assertSamePointLedgerEffect(winner, pointEntry);
      throw error;
    }
  }

  create(_createPointDto: CreatePointDto) {
    void _createPointDto;
    return 'This action adds a new point';
  }

  findAll() {
    return `This action returns all point`;
  }

  async getPoint(id: string) {
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(id) }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }>();
    if (!user) {
      return { point: 0 };
    }
    // Both totals in one pass: one group per type instead of two aggregations.
    const totals = await this.pointModel.aggregate<{
      _id: 'add' | 'remove';
      totalPoints: number;
    }>([
      {
        $match: {
          user_id: user._id,
          type: { $in: ['add', 'remove'] },
        },
      },
      { $group: { _id: '$type', totalPoints: { $sum: '$point' } } },
    ]);
    const totalPointsAdd =
      totals.find((row) => row._id === 'add')?.totalPoints ?? 0;
    const totalPointsRemove =
      totals.find((row) => row._id === 'remove')?.totalPoints ?? 0;
    const totalPoints =
      totalPointsAdd - totalPointsRemove > -1
        ? totalPointsAdd - totalPointsRemove
        : 0;
    return { point: totalPoints };
  }

  update(id: number, _updatePointDto: UpdatePointDto) {
    void _updatePointDto;
    return `This action updates a #${id} point`;
  }

  remove(id: number) {
    return `This action removes a #${id} point`;
  }

  async getListReferral(id: string) {
    const user = await this.userModel
      .findOne({ _id: new Types.ObjectId(id) }, { _id: 1 })
      .lean<{ _id: Types.ObjectId }>();
    if (!user) {
      return [];
    }
    /*
     * `select` is the privacy boundary, and it belongs here rather than in the
     * client.
     *
     * These populates used to hand back WHOLE user documents, so a member
     * received every field on each friend they invited — email and mobile among
     * them — and `apps/app/src/api/referralMapper.ts` masked it afterwards. A
     * mask on the client protects nobody: the data has already crossed the wire,
     * sat in any proxy log, and is readable by anyone calling the API directly.
     * It was also a PDPA exposure, handing a friend's contact details to another
     * member with no consent step anywhere.
     *
     * Named fields only. A wildcard would silently start leaking whatever the
     * User schema grows next, which is exactly how this got here.
     */
    const credited = await this.pointModel
      .find({ user_id: user._id, action: 'referral' })
      .populate({
        path: 'user_id',
        model: 'User',
        select: '_id username',
      })
      .populate({
        path: 'referral_id',
        model: 'User',
        select: '_id username',
      })
      .exec();

    /*
     * Friends who joined, which since #2352 is every referred friend.
     *
     * Signing up pays nothing now, so there is no ledger row to list — the
     * `credited` rows above are historical, from the era of the flat 50-point
     * bonus. `User.referred_by` is the durable record, and these synthetic
     * rows are what a member actually sees today. Referral POINTS live on the
     * quest screen, not here.
     *
     * They carry `type: 'joined'` and no points. Only `_id` and `username` are
     * selected: the referrer has no business seeing a friend's contact details,
     * and unlike the populated rows above this half is not a legacy leak the
     * client has to mask after the fact.
     */
    const creditedRefereeIds = new Set(
      credited
        .map((row) => refereeIdOf(row as unknown as ReferralPointish))
        .filter(Boolean),
    );

    const invited = await this.userModel
      .find({ referred_by: user._id.toHexString() }, '_id username createdAt')
      .lean();

    const pending = invited
      .filter((row) => !creditedRefereeIds.has(String(row._id)))
      .map((row) => ({
        _id: `joined:${String(row._id)}`,
        createdAt: (row as { createdAt?: Date }).createdAt,
        point: 0,
        referral_id: { _id: String(row._id), username: row.username },
        type: 'joined',
        action: 'referral',
      }));

    /*
     * Which of these friends have actually SHOPPED, and what they have paid the
     * inviter.
     *
     * The client used to answer the first question by hardcoding every live row
     * as "account", so the invitation list's "Shopped with Us" tab was empty for
     * every member, always. It could not do better: nothing in the payload above
     * carries a purchase. The answer has to be made here.
     */
    const summaries = await this.summariseInvitedFriends(
      user._id,
      invited.map((row) => row._id as Types.ObjectId),
    );
    const decorate = <T>(
      row: T,
      refereeId: string,
    ): T &
      Partial<
        Record<
          'has_shopped' | 'bonus_conversion_count' | 'bonus_earned',
          unknown
        >
      > => {
      const summary = summaries.byFriend.get(refereeId);
      return {
        ...row,
        has_shopped: summary?.hasShopped ?? false,
        bonus_conversion_count: summary?.bonusConversionCount ?? 0,
        bonus_earned: summary?.bonusEarned ?? 0,
        bonus_currency: summaries.currency,
      };
    };

    return [
      ...credited.map((row) =>
        decorate(
          plainRow(row),
          refereeIdOf(row as unknown as ReferralPointish),
        ),
      ),
      ...pending.map((row) => decorate(row, refereeIdOf(row))),
    ];
  }

  /**
   * The two signals behind a friend's row, resolved in one place.
   *
   * They are deliberately separate queries because they answer different
   * questions. An approved conversion means the friend shopped, whether or not
   * it earned anything — a purchase made while the bonus was switched off, or
   * their eleventh, pays nothing but is still shopping. A payout row is money
   * the inviter was actually paid, which is what the row's dots and total count.
   */
  private async summariseInvitedFriends(
    referrerId: Types.ObjectId,
    friendIds: readonly Types.ObjectId[],
  ): Promise<{
    byFriend: ReadonlyMap<string, ReferralFriendSummary>;
    currency: string;
  }> {
    if (friendIds.length === 0) {
      return { byFriend: new Map(), currency: '' };
    }

    const [purchaserIds, payoutRows, latestBonus] = await Promise.all([
      /*
       * Scoped by the indexed `user_id`, so the tolerant user-scoped status
       * match is the right one — a row stored as 'Paid' is displayed as settled
       * cashback elsewhere and must count here too. `notASyntheticPayoutFilter`
       * is load-bearing: a friend's OWN referral bonus and quest prize are
       * conversions on their account but are not purchases, and without this a
       * friend who never shopped would appear under "Shopped with Us".
       */
      this.conversionModel.distinct('user_id', {
        user_id: { $in: friendIds },
        conversion_status: approvedConversionStatusMongoMatchUserScoped(),
        ...notASyntheticPayoutFilter,
      }),
      this.referralPayoutModel
        .find(
          { referrer_id: referrerId, referee_id: { $in: friendIds } },
          'referee_id bonus_amount',
        )
        .lean(),
      /*
       * ReferralPayout records the amount but not the currency, so it comes from
       * the money itself: the inviter's most recent referral-bonus conversion.
       * One value for the whole list — a member trades in one market, and when
       * they have no bonus yet every total is zero and the currency is unused.
       */
      this.conversionModel
        .findOne(
          { user_id: referrerId, offer_name: REFERRAL_BONUS_OFFER_NAME },
          'currency',
        )
        .sort({ datetime_conversion: -1 })
        .lean(),
    ]);

    return {
      byFriend: summariseReferralFriends({
        approvedPurchaserIds: (purchaserIds as unknown[]).map((id) =>
          String(id),
        ),
        payouts: (
          payoutRows as unknown as {
            referee_id?: unknown;
            bonus_amount?: unknown;
          }[]
        ).map((row) => ({
          refereeId: String(row.referee_id ?? ''),
          bonusAmount: Number(row.bonus_amount ?? 0),
        })),
      }),
      currency: String(
        (latestBonus as { currency?: unknown } | null)?.currency ?? '',
      ),
    };
  }

  /**
   * Every quest running right now, GGQ and sponsor quests together.
   *
   * `getQuestOpen` answers "THE quest", which only had one right answer while
   * a single campaign could be live. This is the list the customer's quest
   * index renders; tapping a card opens that quest by id.
   *
   * Deliberately unpinned — this is the one read that WANTS every kind. Tasks
   * are dropped from each row: a list of cards does not need them, and
   * carrying every task of every live quest makes the payload grow with the
   * catalogue.
   */
  async getLiveQuests() {
    const quests = await this.questModel
      .find(activeQuestFilter())
      .sort({ start_date: -1, _id: -1 })
      .lean();
    return orderLiveQuests(quests as Record<string, any>[]).map((quest) => {
      const { tasks: _tasks, ...withoutTasks } = this.publicQuestRecord(
        quest as any,
      ) as Record<string, unknown>;
      return withoutTasks;
    });
  }

  async getQuestOpen() {
    const quest = await this.questModel
      .findOne(activeQuestFilter(new Date(), { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .populate({ path: 'tasks.offer', select: PUBLIC_QUEST_TASK_OFFER_SELECT })
      .lean();
    return quest
      ? this.publicQuestRecord(
          await this.withCustomerTaskOfferNames(quest as any),
        )
      : quest;
  }

  /**
   * #2839 — a customer quest names each task's shop like the shop page: the
   * linked Brand's name, else the display/partner name without programme
   * text. Only `offer_name_display` changes; `brand_id` is dropped by the
   * public field allowlist. Admin quest reads never come through here.
   */
  private async withCustomerTaskOfferNames(
    quest: Record<string, any>,
  ): Promise<Record<string, any>> {
    const tasks: unknown[] = Array.isArray(quest.tasks) ? quest.tasks : [];
    const populated = (offer: unknown): offer is Record<string, unknown> =>
      Boolean(offer) &&
      typeof offer === 'object' &&
      !(offer instanceof Types.ObjectId);
    const offers = tasks
      .map((task) => (task as { offer?: unknown } | null)?.offer)
      .filter(populated);
    if (offers.length === 0) return quest;
    const brandNames = await loadLinkedBrandNames(this.brandModel, offers);
    return {
      ...quest,
      tasks: tasks.map((task) => {
        const offer = (task as { offer?: unknown } | null)?.offer;
        return populated(offer)
          ? {
              ...(task as Record<string, unknown>),
              offer: withCustomerOfferName(offer, brandNames),
            }
          : task;
      }),
    };
  }

  async getQuestSocial(userId: string) {
    const quest = await this.questModel
      .findOne(activeQuestFilter(new Date(), { questType: 'ggq' }))
      .sort({ start_date: -1, _id: -1 })
      .lean();
    if (!quest) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    const socialRewards = await this.socialRewardModel
      .find({
        user_id: new Types.ObjectId(userId),
      })
      .lean();
    return {
      quest: this.publicQuestRecord(quest as any),
      socialRewards,
    };
  }
  async questSocial(userId: string, type: string, action: string) {
    if (![type, action].every((value) => /^[^:\s]+$/.test(value?.trim()))) {
      throw new HttpException('Invalid social reward identity', 400);
    }
    const quest = await this.questModel
      .findOne({
        $and: [
          activeQuestFilter(new Date(), { questType: 'ggq' }),
          {
            $or: [
              { reward_model: { $exists: false } },
              { reward_model: 'legacy_v1' },
            ],
          },
        ],
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
      })
      .sort({ start_date: -1, _id: -1 })
      .lean();
    if (!quest) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    this.assertLegacyPayoutConfigChecksum(quest as any);
    const normalizedType = type.trim();
    const normalizedAction = action.trim();
    const allowlist = legacySocialRewardAllowlist(quest as any);
    if (
      !allowlist.some(
        (pair) =>
          pair.type === normalizedType && pair.action === normalizedAction,
      )
    ) {
      throw new HttpException(
        'Social reward is not configured for this quest',
        400,
      );
    }
    const payoutKey = legacySocialPayoutKey(
      quest._id,
      userId,
      normalizedType,
      normalizedAction,
    );
    const socialReward = await this.socialRewardModel.findOneAndUpdate(
      { legacy_payout_key: payoutKey },
      {
        $setOnInsert: {
          user_id: new Types.ObjectId(userId),
          quest_id: new Types.ObjectId(quest._id),
          reward_status: false,
          type: normalizedType,
          action: normalizedAction,
          legacy_payout_key: payoutKey,
        },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    );
    return socialReward?.toObject?.() ?? socialReward;
  }

  async updateQuestSocial(userId: string, id: string) {
    const socialReward = await this.socialRewardModel.findOne({
      _id: new Types.ObjectId(id),
      user_id: new Types.ObjectId(userId),
    });
    if (!socialReward) {
      throw new HttpException('Social reward not found', 404);
    }
    const quest = await this.questModel
      .findOne({
        _id: socialReward.quest_id,
        legacy_payout_reconciliation_status: 'ready',
        legacy_payout_reconciliation_version: 1,
        $or: [
          { reward_model: { $exists: false } },
          { reward_model: 'legacy_v1' },
        ],
      })
      .lean();
    if (!quest) {
      throw new HttpException('Legacy quest rewards are not reconciled', 409);
    }
    this.assertLegacyPayoutConfigChecksum(quest as any);
    const allowlist = legacySocialRewardAllowlist(quest as any);
    if (
      !allowlist.some(
        (pair) =>
          pair.type === socialReward.type &&
          pair.action === socialReward.action,
      )
    ) {
      throw new HttpException('Social reward is not configured', 409);
    }
    const payoutKey = legacySocialPayoutKey(
      socialReward.quest_id,
      userId,
      socialReward.type,
      socialReward.action,
    );
    if (socialReward.legacy_payout_key !== payoutKey) {
      throw new HttpException('Social reward identity mismatch', 409);
    }
    if (socialReward.reward_status) return socialReward;
    const completedClaims = await this.socialRewardModel.countDocuments({
      quest_id: socialReward.quest_id,
      user_id: new Types.ObjectId(userId),
      reward_status: true,
    });
    if (completedClaims >= allowlist.length) {
      throw new HttpException('Social reward campaign cap reached', 409);
    }
    // prod-readiness F8 (reviewed): this credits legacy social-quest points on
    // the user's self-report — there is no server-side proof the social action
    // (follow/share) actually happened. This was reviewed and is intentional for
    // now: (a) these points are NOT withdrawable — checkWithdraw/MyCashback never
    // read the Point ledger, so this is a leaderboard/reward-integrity matter,
    // not a money path; (b) the credit is idempotent (addPointsToUser dedupes on
    // the payoutKey below, and the atomic reward_status flip guards concurrency);
    // (c) it is bounded per quest by the allowlist-size cap above. Whether to
    // require verification (e.g. gate behind admin approval, like referral
    // approve) is a PRODUCT decision, not a bug fix — do not change this credit
    // path without that sign-off, as it removes instant social rewards.
    await this.addPointsToUser(
      userId,
      50,
      0,
      `reward_quest_social:${socialReward.type}:${socialReward.action}:${socialReward._id.toString()}`,
      payoutKey,
    );
    const result = await this.socialRewardModel.findOneAndUpdate(
      {
        _id: socialReward._id,
        user_id: new Types.ObjectId(userId),
        legacy_payout_key: payoutKey,
        reward_status: false,
      },
      {
        $set: {
          reward_status: true,
        },
      },
      { returnDocument: 'after' },
    );
    if (!result) {
      const winner = await this.socialRewardModel.findOne({
        _id: socialReward._id,
        user_id: new Types.ObjectId(userId),
        legacy_payout_key: payoutKey,
        reward_status: true,
      });
      if (winner) return winner;
      throw new HttpException('Social reward claim changed concurrently', 409);
    }
    return result;
  }

  async getQuestAll() {
    const quest = await this.questModel
      .find({ publication_status: { $ne: 'draft' } })
      .lean();
    if (!quest || quest.length === 0) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    return quest.map((item) =>
      this.publicQuestRecord(item as any, { canonicalize: true }),
    );
  }

  async getQuestEndTRound(
    startDate: string,
    endDate: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (isEmptyCountryAssignment(access.countrySet)) {
      return [];
    }
    const consversion = await this.conversionModel
      .find(
        mergeMarketScope(
          {
            // datetime_conversion: {
            //   $gte: new Date(startDate),
            //   $lte: new Date(endDate),
            // },
            offer_name: 'reward_conversion_quest',
            adv_sub2: `Reward Quest ${startDate} - ${endDate}`,
          },
          access.countrySet,
        ),
      )
      .sort({ createdAt: 1 })
      .lean();
    if (!consversion || consversion.length === 0) {
      throw new HttpException(
        'There are no active quests right now. Please check back later.',
        400,
      );
    }
    return consversion;
  }
}
