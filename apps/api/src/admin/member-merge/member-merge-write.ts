import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
  NotImplementedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientSession, Connection, Model } from 'mongoose';
import mongoose, { Types } from 'mongoose';

import {
  ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
  ADMIN_V2_MEMBER_MERGE_RETRY_AFTER_SECONDS,
  ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME,
  adminV2MemberMergeAlreadyMessage,
  adminV2MemberMergeBlock,
  adminV2MemberMergeClosedLabel,
  type AdminV2MemberMergeBlockFacts,
  type AdminV2MemberMergeMoved,
  type AdminV2MemberMergeResponse,
  type AdminV2MemberMergeStoredPicture,
} from '@gogocash/contracts';

import type { User } from 'src/user/schemas/user.schema';
import type { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { isUnsentReservedWithdrawStatus } from 'src/withdraw/withdraw-status';
import type { AdminActor } from '../activity/admin-activity.actor';
import { buildReadMetadata } from '../activity/admin-activity-read';
import type { AdminActivityService } from '../activity/admin-activity.service';
import type { Membership } from '../membership/schemas/membership.schema';
import { isAccountDisabled } from '../wallets/frozen-wallet-refusal';
import {
  assertInScope,
  marketCodesOf,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  MEMBER_MERGE_MEMBERSHIP_PROJECTION,
  memberMergeDeletion,
  memberMergeGoGoPassOf,
  memberMergeIdForms,
  memberMergeKeptName,
  memberMergeMarket,
  memberMergeName,
  memberMergePointer,
  type MemberMergeMembershipRow,
  type MemberMergeUserRow,
} from './member-merge-facts';
import {
  MEMBER_MERGE_MOVERS,
  emptyMemberMergeMoved,
  memberMergeFieldsWithoutMover,
  type MemberMergeMover,
} from './member-merge-movers';
import {
  MemberMergeTrail,
  type MemberMergeLatePass,
  type MemberMergeMoverModels,
} from './member-merge-record-movers';
import {
  memberMergeLateMoved,
  recordMemberMergeLateMoves,
  type MemberMergeLateSource,
} from './member-merge-late-trail';
import { isMemberMergeEnabled } from './member-merge-switch';
import type { MemberMerge } from './schemas/member-merge.schema';

/**
 * #4336 slice B1: the safety frame of `POST /admin/member-merges`. It moves
 * no member data or money itself: the movers (`member-merge-movers.ts`) do,
 * and slice B1 has none, so this refuses with 501 before any read. Nothing
 * calls it from a route yet; the route stays the 501 stub until slice B2.
 *
 * Order (the contract's `mergeId` rules 1 to 5):
 * 1. Not complete (a `move` field of the inventory has no mover): 501.
 *    Switch off: 403. No admin scope, or one whose halves disagree: 403
 *    (#5601 follow-ups 21 and 35; never read as head office). Ids not 24
 *    hex, or the same twice: 400.
 * 2. The `member_merges` index exists (created once), else 503.
 * 3. The `mergeId` lookup, before any refusal on the accounts' state: a
 *    finished merge of the same kept and closed accounts replays 201
 *    `duplicate: true`, once both stored accounts are inside the admin's
 *    markets (else 403 `MEMBER_MERGE_REPLAY_OUT_OF_SCOPE`: the merge went
 *    through, so the page keeps the id; review L1 on #5671) and the replay
 *    is logged as a personal-data read (#5601 follow-up 22); another pair or
 *    side is 409; a committed `running` record is 503.
 * 4. One transaction:
 *    a. claim: insert the record first, on the unique `merge_id` index. A
 *       second request with the same id while this runs gets a WriteConflict
 *       here and answers 503 "still running"; after this commits it gets
 *       E11000 and replays the result.
 *    b. lock both accounts: `$inc` `withdraw_lock_seq` and
 *       `quest_task_award_lock_seq`, the per-member serialization point that
 *       withdrawal creation, wallet adjustments and quest awards already
 *       write. Any other open transaction on either account (another merge in
 *       either direction, a withdrawal, a freeze) makes one of the two fail
 *       with a WriteConflict; here that answers 503 "being changed", never a
 *       4xx, and a retry after the other commits sees its result. A money
 *       write that loses to the merge retries after it commits, and is then
 *       refused: every lock site matches only an account with no merge
 *       pointer (`src/user/merged-account-lock.ts`, #5199 review M2).
 *    c. 404 and the scope 403 on the locked rows.
 *    d. every block, re-checked on the locked rows and the transaction's own
 *       reads: 409 with its message.
 *    e. the movers, in order.
 *    f. `merged_into_user_id` on the closed account, only where it is unset,
 *       with its sessions ended (`session_version`, `sessions_revoked_at`).
 *    g. one `member.accounts_merged` Platform activity entry (AC 15).
 *    h. the record: `done`, with the 201 answer.
 *    A refusal or an error at any step aborts all of it: no record (the id
 *    stays free), no pointer, no activity entry, no lock bump.
 * 5. After the commit, and again on every replay of a finished `mergeId`, each
 *    mover's `afterCommit` (slice B2: conversions written for the closed
 *    account while the merge ran, #5196 review money L1). Its failure is
 *    logged; the 201 stands. This pass is only the first: the record's
 *    `late_sweep_due`, set inside the transaction, makes the scheduled late
 *    sweep (`member-merge-late-sweep.ts`) run it again until a pass finds
 *    nothing (#4336 slice B2 review M1).
 */

/** The API's literal of `ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_CODE`. */
const MYCASHBACK_HQ_ONLY_CODE = 'MEMBER_MERGE_MYCASHBACK_HQ_ONLY';

/**
 * Founder decision, 6 Nov 2026 (privacy review L-P1): a merge that would move
 * MyCashback links (the closed account holds any) needs a head-office admin,
 * as linking a MyCashback account does. A country- or region-scoped Super
 * Admin gets a 403 with a code, on the locked row, before any member data is
 * read for the blocks or moved; the transaction aborts, so nothing is kept.
 * Without links to move, scoped admins keep the market rule.
 */
function assertMyCashbackMoveAllowed(
  closed: { mycashback_linked_ids?: unknown },
  access: AdminGeoAccess,
): void {
  const links = closed.mycashback_linked_ids;
  if (!Array.isArray(links) || links.length === 0) return;
  if (access.scope.kind === 'hq') return;
  throw new ForbiddenException({
    code: MYCASHBACK_HQ_ONLY_CODE,
    message: ADMIN_V2_MEMBER_MERGE_MYCASHBACK_HQ_ONLY_MESSAGE,
  });
}

/** The API's literal of `ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_CODE`. */
const REPLAY_OUT_OF_SCOPE_CODE = 'MEMBER_MERGE_REPLAY_OUT_OF_SCOPE';

/**
 * #4336, review L1 on #5671: a replay of a finished `mergeId` whose stored
 * accounts are not both inside the admin's markets any more. The merge went
 * through, so this 403 carries a code: the page keeps the id instead of
 * reading it as "nothing moved". Only the replay answers it; a new merge
 * outside the markets keeps the plain out-of-scope 403.
 */
function assertReplayInScope(
  row: { market?: unknown } | undefined,
  access: AdminGeoAccess,
): void {
  try {
    assertInScope(marketCodesOf(row ?? {}), access.countrySet);
  } catch (error) {
    if (!(error instanceof ForbiddenException)) throw error;
    throw new ForbiddenException({
      code: REPLAY_OUT_OF_SCOPE_CODE,
      message: ADMIN_V2_MEMBER_MERGE_REPLAY_OUT_OF_SCOPE_MESSAGE,
    });
  }
}

/** A 503 the route answers with `Retry-After`; the same request may pass later. */
export class MemberMergeRetryLaterException extends ServiceUnavailableException {
  readonly retryAfterSeconds = ADMIN_V2_MEMBER_MERGE_RETRY_AFTER_SECONDS;
}

/** The claim found a committed record with this id after the lookup missed it. */
class MergeIdTaken extends Error {}

export type MemberMergeWriteDeps = {
  connection: Pick<Connection, 'startSession'>;
  userModel: Model<User>;
  memberMergeModel: Model<MemberMerge>;
  withdrawModel: Model<Withdraw>;
  membershipModel: Model<Membership>;
  /** `appendRequired` for the merge entry, `appendRead` for a replay. */
  adminActivity: Pick<AdminActivityService, 'appendRequired' | 'appendRead'>;
  /**
   * The movers to run; `MEMBER_MERGE_MOVERS` when absent. Only a spec may
   * pass others: outside Jest (`NODE_ENV=test`) any mover not in
   * `MEMBER_MERGE_MOVERS` is refused with the 501, so no caller can claim
   * the `move` fields with a stand-in and skip the gate (#5199 review L6).
   */
  movers?: readonly MemberMergeMover[];
  /** The collections the slice B2 movers write (`MemberMergeMoveContext.models`). */
  moverModels?: MemberMergeMoverModels;
};

export type MemberMergeWriteInput = {
  keptUserId: string;
  closedUserId: string;
  /** Validated by the route: trimmed, 1 to 500 characters. */
  reason: string;
  /** Validated by the route: 1 to 128 of A-Z a-z 0-9 . _ : - */
  mergeId: string;
  /** Already stored by the route (slice B2); names and types only. */
  pictures: AdminV2MemberMergeStoredPicture[];
  actor: AdminActor;
  /**
   * The admin's scope, resolved by the route from the request. Required, with
   * no default (#5601 follow-ups 21 and 35): a call without one, or with one
   * whose halves disagree, is refused 403 before anything is read, and is
   * never read as head office. A route that has no `AdminScopeService`
   * refuses before it calls this.
   */
  access: AdminGeoAccess;
  now?: Date;
  env?: NodeJS.ProcessEnv;
};

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** The `users` fields the write reads from the rows it locks. */
const LOCKED_USER_PROJECTION = {
  _id: 1,
  username: 1,
  market: 1,
  wallet_frozen: 1,
  // #5862 X3: read from the locked row, as the frozen flag is.
  disabled: 1,
  anonymized_at: 1,
  deletion_requested_at: 1,
  deletion_scheduled_for: 1,
  merged_into_user_id: 1,
  mycashback_linked_ids: 1,
} as const;
const MEMBERSHIP_ROWS_MAX = 10;

const indexReady = new WeakMap<object, Promise<void>>();
const logger = new Logger('MemberMergeWrite');

function hexId(value: unknown): Types.ObjectId {
  if (typeof value !== 'string' || !OBJECT_ID_HEX.test(value)) {
    throw new BadRequestException(ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE);
  }
  return new Types.ObjectId(value.toLowerCase());
}

function isWriteConflict(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 112;
}

function isDuplicateKey(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 11000 || code === 11001;
}

/** The movers a run may use (see `MemberMergeWriteDeps.movers`). */
function moversFor(
  deps: MemberMergeWriteDeps,
  env: NodeJS.ProcessEnv,
): readonly MemberMergeMover[] {
  const movers = deps.movers ?? MEMBER_MERGE_MOVERS;
  const injected = movers.some((mover) => !MEMBER_MERGE_MOVERS.includes(mover));
  if (injected && env.NODE_ENV !== 'test') {
    throw new NotImplementedException(ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE);
  }
  return movers;
}

export async function runMemberMerge(
  deps: MemberMergeWriteDeps,
  input: MemberMergeWriteInput,
): Promise<AdminV2MemberMergeResponse> {
  const movers = moversFor(deps, process.env);
  if (memberMergeFieldsWithoutMover(movers).length > 0) {
    throw new NotImplementedException(ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE);
  }
  if (!isMemberMergeEnabled()) {
    throw new ForbiddenException(ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE);
  }
  requireAdminGeoAccess(input.access);
  const keptId = hexId(input.keptUserId);
  const closedId = hexId(input.closedUserId);
  if (keptId.equals(closedId)) {
    throw new BadRequestException(ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE);
  }

  await ensureIndexReady(deps.memberMergeModel);
  const replay = await lookUp(deps, input, keptId, closedId);
  if (replay) {
    await afterCommit(deps, movers, input.mergeId, keptId, closedId, 'replay');
    return replay;
  }
  let answer: AdminV2MemberMergeResponse;
  try {
    answer = await mergeInTransaction(deps, input, movers, keptId, closedId);
  } catch (error) {
    if (!(error instanceof MergeIdTaken)) throw error;
    // Committed between the lookup and the claim: answer it as rule 4 or 5.
    const settled = await lookUp(deps, input, keptId, closedId);
    if (!settled) {
      throw new MemberMergeRetryLaterException(
        ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
      );
    }
    answer = settled;
  }
  await afterCommit(
    deps,
    movers,
    input.mergeId,
    keptId,
    closedId,
    'after_commit',
  );
  return answer;
}

/**
 * Step 5: each mover's `afterCommit`, one after another, outside the
 * transaction. The merge is committed, so a failure here is logged (the
 * `mergeId` and the error name only) and the answer stands; the late sweep
 * runs it again (the record's `late_sweep_due`).
 */
async function afterCommit(
  deps: MemberMergeWriteDeps,
  movers: readonly MemberMergeMover[],
  mergeId: string,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
  source: MemberMergeLateSource,
): Promise<void> {
  const passes: MemberMergeLatePass[] = [];
  try {
    for (const mover of movers) {
      if (!mover.afterCommit) continue;
      passes.push(
        await mover.afterCommit({
          keptId,
          closedId,
          mergeId,
          models: deps.moverModels,
        }),
      );
    }
  } catch (error) {
    logger.error(
      `member merge ${mergeId}: the after-commit move failed (${errorNameOf(error)}); the late sweep runs it again`,
    );
  }
  try {
    // Privacy review M-P1 and L-P4: on the same record, and one system
    // activity entry, whatever moved (also when a later mover failed).
    const moved = await recordMemberMergeLateMoves(deps, {
      mergeId,
      keptId,
      closedId,
      moved: memberMergeLateMoved(passes),
      source,
    });
    if (moved > 0) {
      logger.warn(
        `member merge ${mergeId}: moved ${moved} late row(s) after the commit`,
      );
    }
  } catch (error) {
    logger.error(
      `member merge ${mergeId}: the after-commit record failed (${errorNameOf(error)})`,
    );
  }
}

/** The error's class name, never its message (privacy review L-P5). */
function errorNameOf(error: unknown): string {
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === 'string' && name ? name.slice(0, 80) : 'Error';
}

/**
 * The record's unique index, created once per model before the first claim.
 * Until that has succeeded nothing is written: the claim is only atomic with
 * the index in place.
 */
async function ensureIndexReady(model: Model<MemberMerge>): Promise<void> {
  let ready = indexReady.get(model);
  if (!ready) {
    ready = model.createIndexes().then(() => undefined);
    indexReady.set(model, ready);
  }
  try {
    await ready;
  } catch {
    indexReady.delete(model);
    throw new MemberMergeRetryLaterException(
      ADMIN_V2_MEMBER_MERGE_UNAVAILABLE_MESSAGE,
    );
  }
}

/**
 * Rules 2, 4 and 5 for a committed record under this id; null when there is
 * none. Every replay goes through here, the one after a claim that lost to a
 * commit included.
 */
async function lookUp(
  deps: MemberMergeWriteDeps,
  input: Pick<MemberMergeWriteInput, 'mergeId' | 'actor' | 'access'>,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
): Promise<AdminV2MemberMergeResponse | null> {
  const record = (await deps.memberMergeModel
    .findOne({ merge_id: input.mergeId })
    .lean()
    .exec()) as unknown as MemberMerge | null;
  if (!record) return null;
  const samePair =
    keptId.equals(record.kept_user_id) &&
    closedId.equals(record.closed_user_id);
  if (!samePair) {
    // Coded (FEATURE_ERROR_CODES) so the admin error kit reads the admin's
    // own earlier try, not someone else's change (#5710 round 2).
    throw new ConflictException({
      code: 'REQUEST_KEY_REUSED',
      message: ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
    });
  }
  if (record.status !== 'done' || !record.result) {
    throw new MemberMergeRetryLaterException(
      ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
    );
  }
  await releaseReplay(deps, input, keptId, closedId);
  return { ...record.result, duplicate: true };
}

/**
 * #5601 follow-up 22 (privacy review 2): the stored result names both
 * members and holds the reason and the picture names. Rule 1 keeps the
 * lookup before every refusal on the accounts' state, so a paid-for merge
 * always replays; but only to an admin whose markets hold both stored
 * accounts as they are stored now (a row with no market, or no row, is
 * outside a country or region admin, as on a new merge), and each replay is
 * logged as a personal-data read naming both members before it is answered.
 * A refusal here is the coded 403 (`assertReplayInScope`), logs nothing, and
 * the after-commit pass does not run; if the read cannot be logged, the
 * replay fails (a 5xx: the page keeps the id). A
 * still-running id never reaches this: it stays a 503 (rule 2).
 */
async function releaseReplay(
  deps: MemberMergeWriteDeps,
  input: Pick<MemberMergeWriteInput, 'actor' | 'access'>,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
): Promise<void> {
  const rows = (await deps.userModel
    .find({ _id: mongoose.trusted({ $in: [keptId, closedId] }) })
    .select({ _id: 1, market: 1 })
    .lean()
    .exec()) as unknown as { _id: unknown; market?: unknown }[];
  for (const id of [keptId, closedId]) {
    const row = rows.find((one) => String(one._id) === id.toHexString());
    assertReplayInScope(row, input.access);
  }
  await deps.adminActivity.appendRead({
    actor_id: input.actor.id,
    actor_label: input.actor.label,
    action: ADMIN_V2_MEMBER_MERGE_RESULT_READ_ACTION,
    entity_type: 'user',
    entity_id: keptId.toHexString(),
    summary: 'Replayed a finished account merge',
    // `buildReadMetadata` reads `_id`: both members, never their data.
    metadata: buildReadMetadata({
      result: {
        data: [{ _id: keptId.toHexString() }, { _id: closedId.toHexString() }],
      },
    }),
  });
}

async function mergeInTransaction(
  deps: MemberMergeWriteDeps,
  input: MemberMergeWriteInput,
  movers: readonly MemberMergeMover[],
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
): Promise<AdminV2MemberMergeResponse> {
  const now = input.now ?? new Date();
  const access = input.access;
  const session = await deps.connection.startSession();
  let response: AdminV2MemberMergeResponse | undefined;
  try {
    await session.withTransaction(async () => {
      response = undefined;
      const recordId = await claim(deps, session, input, keptId, closedId, now);
      const [kept, closed] = await lockBoth(deps, session, keptId, closedId);
      assertInScope(marketCodesOf(kept), access.countrySet);
      assertInScope(marketCodesOf(closed), access.countrySet);
      assertMyCashbackMoveAllowed(
        closed as { mycashback_linked_ids?: unknown },
        access,
      );
      await recheckBlocks(deps, session, kept, closed, access, now, input.env);

      let moved: AdminV2MemberMergeMoved = emptyMemberMergeMoved();
      const trail = new MemberMergeTrail();
      const reported = new Set<string>();
      for (const mover of movers) {
        const part = await mover.move({
          session,
          keptId,
          closedId,
          mergeId: input.mergeId,
          now,
          models: deps.moverModels,
          trail,
        });
        // #5199 review L5: each `moved` key has one owner. A second mover
        // reporting it would silently replace the first one's figure in the
        // audit entry and the stored answer, so the merge aborts instead.
        for (const key of Object.keys(part)) {
          if (reported.has(key)) {
            throw new Error(`member merge: two movers report moved.${key}`);
          }
          reported.add(key);
        }
        moved = { ...moved, ...part };
      }

      await pointClosedAtKept(deps, session, keptId, closedId, now);
      const keptName = memberMergeName(kept);
      const result: Omit<AdminV2MemberMergeResponse, 'duplicate'> = {
        mergeId: input.mergeId,
        mergedAt: now.toISOString(),
        mergedBy: input.actor.label,
        keptUserId: keptId.toHexString(),
        keptName,
        closedUserId: closedId.toHexString(),
        closedLabel: adminV2MemberMergeClosedLabel(keptName),
        reason: input.reason,
        pictures: input.pictures,
        moved,
        activityAction: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
      };
      await deps.adminActivity.appendRequired(
        {
          actor_type: 'admin',
          actor_id: input.actor.id,
          actor_label: input.actor.label,
          action: ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
          entity_type: 'user',
          entity_id: keptId.toHexString(),
          summary: 'Merged two member accounts',
          metadata: {
            merge_id: input.mergeId,
            kept_user_id: keptId.toHexString(),
            closed_user_id: closedId.toHexString(),
            reason: input.reason,
            pictures: input.pictures,
            moved,
            audit: trail.audit(),
          },
        },
        session,
      );
      const finished = await deps.memberMergeModel
        .updateOne(
          { _id: recordId, status: 'running' },
          {
            $set: {
              status: 'done',
              merged_at: now,
              moved,
              result,
              // Privacy review M-P1: per-collection counts of what moved and
              // what was left, and the ids of the rows that moved.
              audit: trail.audit(),
              moved_ids: trail.movedIds(),
              removed_ids: trail.removedIds(),
              moved_ids_truncated: trail.truncated(),
              // #4336 slice B2 review M1: written with the merge, so the
              // late sweep runs even if this process stops right now.
              late_sweep_due: true,
            },
          },
          { session },
        )
        .exec();
      if (finished.matchedCount !== 1) {
        throw new Error('member merge record changed inside its transaction');
      }
      response = { ...result, duplicate: false };
    });
  } finally {
    await session.endSession();
  }
  if (!response) throw new Error('member merge was not committed');
  return response;
}

/** Step a: the atomic `mergeId` claim, inserted first (rule 2 and 3). */
async function claim(
  deps: MemberMergeWriteDeps,
  session: ClientSession,
  input: MemberMergeWriteInput,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
  now: Date,
): Promise<Types.ObjectId> {
  try {
    const [record] = await deps.memberMergeModel.create(
      [
        {
          merge_id: input.mergeId,
          status: 'running',
          kept_user_id: keptId,
          closed_user_id: closedId,
          merged_by_id: input.actor.id,
          merged_by_label: input.actor.label,
          reason: input.reason,
          pictures: input.pictures,
          started_at: now,
          moved: emptyMemberMergeMoved(),
        },
      ],
      { session },
    );
    return (record as unknown as { _id: Types.ObjectId })._id;
  } catch (error) {
    // Another open transaction holds this id: it is still running (rule 2).
    if (isWriteConflict(error)) {
      throw new MemberMergeRetryLaterException(
        ADMIN_V2_MEMBER_MERGE_RUNNING_MESSAGE,
      );
    }
    if (isDuplicateKey(error)) throw new MergeIdTaken();
    throw error;
  }
}

/**
 * Step b: both accounts, in a fixed order, through the per-member lock
 * counters. A WriteConflict means another transaction is writing one of them
 * right now: 503, never a 4xx (the page keeps its id and tries again).
 */
async function lockBoth(
  deps: MemberMergeWriteDeps,
  session: ClientSession,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
): Promise<[MemberMergeUserRow, MemberMergeUserRow]> {
  const lock = async (id: Types.ObjectId) => {
    try {
      return (await deps.userModel
        .findOneAndUpdate(
          { _id: id },
          { $inc: { withdraw_lock_seq: 1, quest_task_award_lock_seq: 1 } },
          {
            session,
            returnDocument: 'after',
            projection: LOCKED_USER_PROJECTION,
          },
        )
        .lean()
        .exec()) as unknown as MemberMergeUserRow | null;
    } catch (error) {
      if (isWriteConflict(error)) {
        throw new MemberMergeRetryLaterException(
          ADMIN_V2_MEMBER_MERGE_ACCOUNT_BUSY_MESSAGE,
        );
      }
      throw error;
    }
  };
  const keptFirst = keptId.toHexString() < closedId.toHexString();
  const first = await lock(keptFirst ? keptId : closedId);
  const second = await lock(keptFirst ? closedId : keptId);
  const kept = keptFirst ? first : second;
  const closed = keptFirst ? second : first;
  if (!kept || !closed) {
    throw new NotFoundException(ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE);
  }
  return [kept, closed];
}

/**
 * Step d (spec AC 4): the contract's blocks, in its order, from the locked
 * user rows and this transaction's own reads of withdrawals and memberships.
 * A block found here is a 409 with its message, and the transaction aborts.
 */
async function recheckBlocks(
  deps: MemberMergeWriteDeps,
  session: ClientSession,
  kept: MemberMergeUserRow,
  closed: MemberMergeUserRow,
  access: AdminGeoAccess,
  now: Date,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  const facts = async (
    user: MemberMergeUserRow,
  ): Promise<AdminV2MemberMergeBlockFacts> => {
    const id = new Types.ObjectId(String(user._id));
    // One at a time: operations inside one transaction never run in parallel.
    const withdraws = (await deps.withdrawModel
      .find({ user_id: memberMergeIdForms(id) })
      .select({ _id: 0, status: 1 })
      .session(session)
      .lean()
      .exec()) as unknown as { status?: unknown }[];
    const memberships = (await deps.membershipModel
      .find({ user_id: memberMergeIdForms(id) })
      .select(MEMBER_MERGE_MEMBERSHIP_PROJECTION)
      .limit(MEMBERSHIP_ROWS_MAX)
      .session(session)
      .lean()
      .exec()) as unknown as MemberMergeMembershipRow[];
    const mergedInto = await mergedIntoFacts(
      deps,
      session,
      user.merged_into_user_id,
      access,
    );
    return {
      userId: id.toHexString(),
      name: memberMergeName(user),
      deletion: memberMergeDeletion(user),
      mergedInto,
      // #5862 X3: the credit refusals' own predicate (#5325, #5376).
      disabled: isAccountDisabled(user),
      walletFrozen: user.wallet_frozen === true,
      gogopass: memberMergeGoGoPassOf(memberships, now, env),
      pendingWithdrawals: withdraws.filter((row) =>
        isUnsentReservedWithdrawStatus(row.status),
      ).length,
    };
  };
  const keptFacts = await facts(kept);
  const closedFacts = await facts(closed);
  const block = adminV2MemberMergeBlock({
    member: keptFacts,
    other: closedFacts,
    // The switch was read before the transaction; it is not a write-time block.
    switchedOff: false,
    markets: {
      member: memberMergeMarket(kept),
      other: memberMergeMarket(closed),
    },
  });
  if (block) throw new ConflictException(block.message);
}

/** `mergedInto` for a block message: fails closed, names only in scope (L4, L5). */
async function mergedIntoFacts(
  deps: MemberMergeWriteDeps,
  session: ClientSession,
  value: unknown,
  access: AdminGeoAccess,
): Promise<AdminV2MemberMergeBlockFacts['mergedInto']> {
  const pointer = memberMergePointer(value);
  if (!pointer.merged) return null;
  if (!pointer.keptId) {
    return { userId: '', name: ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME };
  }
  const [row] = (await deps.userModel
    .find({ _id: mongoose.trusted({ $in: [pointer.keptId] }) })
    .select({ _id: 1, username: 1, anonymized_at: 1, market: 1 })
    .session(session)
    .lean()
    .exec()) as unknown as MemberMergeUserRow[];
  return {
    userId: pointer.keptId.toHexString(),
    name: memberMergeKeptName(row ?? null, pointer.keptId, access),
  };
}

/**
 * Step f: the closed account now forwards to the kept one. Written only where
 * no pointer is stored, so a pointer that appeared after the re-check (it
 * cannot, under the lock) still fails closed.
 *
 * #4336 slice B2 (the #5196 contract, item 1): in the same write the closed
 * account's sessions end, as "sign out everywhere" does: `session_version`
 * goes up (every token and refresh token minted for it is refused) and
 * `sessions_revoked_at` is stamped (a Firebase login whose `auth_time` is
 * older is refused, SEC-7). `disabled` is never set: that would refuse the
 * closed account's sign-ins before they forward to the kept account.
 *
 * #4336 slice C review round 3 (MR3-6): in the same transaction the kept
 * account lists the closed one in `merged_account_ids`. Erasure finds a kept
 * account's closed accounts only through that list, by `_id`
 * (`closedAccountsOf`); nothing searches for who points at an account. The
 * list's rules:
 * - it holds DIRECT merges only (an account merged into one of these is on
 *   that account's own list);
 * - every listed account points back at the account that lists it (a row
 *   that does not is skipped, never erased with it);
 * - a write that re-points a chain (A into C, C into K, then A pointed at K)
 *   must move A from C's list to K's list in the same transaction.
 */
async function pointClosedAtKept(
  deps: MemberMergeWriteDeps,
  session: ClientSession,
  keptId: Types.ObjectId,
  closedId: Types.ObjectId,
  now: Date,
): Promise<void> {
  const pointed = await deps.userModel
    .updateOne(
      { _id: closedId, merged_into_user_id: null },
      {
        $set: { merged_into_user_id: keptId, sessions_revoked_at: now },
        $inc: { session_version: 1 },
      },
      { session },
    )
    .exec();
  if (pointed.matchedCount !== 1) {
    throw new ConflictException(
      adminV2MemberMergeAlreadyMessage(ADMIN_V2_MEMBER_MERGE_UNKNOWN_KEPT_NAME),
    );
  }
  const listed = await deps.userModel
    .updateOne(
      { _id: keptId },
      { $addToSet: { merged_account_ids: closedId } },
      { session },
    )
    .exec();
  if (listed.matchedCount !== 1) {
    // The kept row is locked by this transaction, so it is there; if not,
    // abort rather than leave a closed account erasure could never find.
    throw new Error(
      'member merge: the kept account could not list the closed one',
    );
  }
}
