import { createHash } from 'crypto';

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { MergedAccountUnresolvedError } from '../../user/merged-account';
import { hasMergePointer } from '../../user/merged-account-lock';
import {
  REFERRAL_CHAIN_WALK_LIMIT,
  referredByReaderFrom,
  walkInviterChain,
} from '../../user/referral-chain';

/**
 * Repairing who invited whom (#2608).
 *
 * WHAT THIS MAY DO — the owner's ruling on the ticket (2026-09-14):
 * "Add a missing inviter only. Not 'move', not 'remove'." A friend is never
 * moved from one inviter to another. So the one write here is filling an EMPTY
 * `User.referred_by`, and a friend who already has an inviter is refused with
 * a message that says why.
 *
 * MONEY. Nothing here pays or claws back cash:
 *  - A repair writes `referred_by` only. The bonus engine reads that field at
 *    the friend's NEXT approved conversion, so the inviter earns from then on,
 *    within the per-friend ceiling. Settled purchases are not reopened.
 *  - When ANY referral bonus has already been credited for the friend, the
 *    repair is refused outright. Those rows record the inviter paid at the
 *    time; re-pointing the attribution beside them would make the ledger and
 *    the member record disagree about who earned, and deciding what should
 *    happen to that money is a separate, explicit decision nobody has made.
 *  - Quest JOIN POINTS are queued (founder decision D17), as the shared
 *    rescue row the nightly matcher and an approved claim write
 *    (`buildReferralAttributionRepairedOutboxDoc`, insert-only), inside this
 *    transaction, so the inviter, the row, the record and the activity entry
 *    commit together or not at all. The quest engine decides whether they
 *    score, by the rules it applies to every rescue.
 *    `REFERRAL_REPAIR_JOIN_POINTS_ENABLED=false` stops the queueing only.
 *
 * UNDO exists for an operator's own mistake. It restores exactly the value the
 * repair replaced, only while the member still holds the repaired inviter, and
 * only while that inviter has nothing recorded for this friend: no referral
 * bonus (paid, waiting or voided) and no quest points on either half. It also
 * waits while an account event for the friend is still in the quest outbox,
 * which the quest engine could be paying at that moment. Once anything is
 * recorded, undo is refused like any other re-pointing.
 *
 * TAMPER-EVIDENT. Every repair and undo is one record in an append-only hash
 * chain: each record's hash covers its own fields and the previous record's
 * hash, and a unique index on `seq` stops two writers forking the chain. Editing
 * or deleting any record breaks every hash after it (`verifyRepairChain`).
 *
 * CONCURRENCY. All writes for one call run in one transaction, and the member
 * write is conditional (`referred_by` still empty, or still the repaired
 * inviter for an undo), so a race is refused instead of overwriting.
 */

export const REPAIR_REASON_MIN = 5;
export const REPAIR_REASON_MAX = 500;

/**
 * The brake for the join points a repair queues (#2608, founder decision D17).
 * On unless the variable is the literal string `false`, the idiom of the
 * runbook's other emergency brakes. The service reads it on every request.
 */
export function repairQueuesJoinPoints(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env.REFERRAL_REPAIR_JOIN_POINTS_ENABLED !== 'false';
}

/**
 * What a repair did with the inviter's join points. `already_queued`: a
 * join-points row for this friend already exists from an earlier rescue or
 * repair, so none was added (one row per friend, ever). `off`: the brake.
 */
export type JoinPointsOutcome = 'queued' | 'already_queued' | 'off';

export type RepairAction = 'set' | 'undo';

export interface RepairRecord {
  id: string;
  seq: number;
  action: RepairAction;
  friend_id: string;
  from_inviter: string | null;
  to_inviter: string | null;
  actor_id: string;
  actor_label: string;
  reason: string;
  occurred_at: Date;
  /** For an undo: the id of the repair it reverses. */
  reverts: string | null;
  prev_hash: string | null;
  hash: string;
}

export type RepairRecordDraft = Omit<RepairRecord, 'id'>;

export interface RepairUser {
  _id: string;
  referred_by?: string | null;
  username?: string;
  /**
   * The merge pointer as stored, raw (#9096). Any value, a malformed one
   * included, means the account was merged into another one.
   */
  merged_into_user_id?: unknown;
}

/** What the tool needs from storage — one Mongo adapter, one test fake. */
export interface AttributionRepairStore {
  readUser(id: string, session?: unknown): Promise<RepairUser | null>;
  /** Referral bonuses credited for this friend (to one inviter, if given). */
  creditedForFriend(
    friendId: string,
    referrerId?: string,
    session?: unknown,
  ): Promise<{ count: number; total: number }>;
  setInviterIfUnset(
    friendId: string,
    inviterId: string,
    session?: unknown,
  ): Promise<boolean>;
  restoreInviterIfStill(
    friendId: string,
    expectedInviter: string,
    previous: string | null,
    session?: unknown,
  ): Promise<boolean>;
  lastRepair(session?: unknown): Promise<RepairRecord | null>;
  findRepair(id: string, session?: unknown): Promise<RepairRecord | null>;
  findUndoOf(repairId: string, session?: unknown): Promise<RepairRecord | null>;
  listForFriend(friendId: string, session?: unknown): Promise<RepairRecord[]>;
  insertRepair(
    doc: RepairRecordDraft,
    session?: unknown,
  ): Promise<RepairRecord>;
  appendActivity(
    input: Record<string, unknown>,
    session?: unknown,
  ): Promise<void>;
  /**
   * Queue the inviter's quest join points for a friend this repair just
   * credited, as the shared rescue row: insert-only on its event id, inside
   * the repair's transaction. A failure must throw, so nothing commits.
   */
  queueJoinPoints(
    friendId: string,
    inviterId: string,
    occurredAt: Date,
    session?: unknown,
  ): Promise<'queued' | 'already_queued'>;
  /** True once this inviter has quest points recorded for this friend, either half. */
  questPointsEarned(
    friendId: string,
    inviterId: string,
    session?: unknown,
  ): Promise<boolean>;
  /** True while an account event for this friend still waits in the quest outbox. */
  joinPointsUnsettled(friendId: string, session?: unknown): Promise<boolean>;
  transaction<T>(fn: (session: unknown) => Promise<T>): Promise<T>;
}

export interface RepairContext {
  store: AttributionRepairStore;
  now: () => Date;
  /** The per-friend ceiling in force, for the preview's effects line. */
  maxConversions: number;
  /** Whether a repair queues the inviter's join points (`repairQueuesJoinPoints`). */
  queueJoinPoints: boolean;
}

export interface RepairActor {
  id: string;
  label: string;
  /** The role claim on the operator's session, written to the activity entry. */
  role?: string;
}

export type RepairBlockCode =
  | 'rewards_already_credited'
  | 'inviter_already_recorded'
  | 'no_change'
  | 'self_referral'
  | 'cycle'
  | 'chain_too_deep'
  | 'inviter_not_found'
  | 'friend_merged'
  | 'inviter_merged'
  | 'merge_link_unresolved';

const BLOCK_MESSAGES: Record<RepairBlockCode, string> = {
  rewards_already_credited:
    'Referral rewards have already been credited for this friend. ' +
    'Repairing the inviter now would leave paid money attributed to a ' +
    'different member, so it is blocked. Any change to rewards already paid ' +
    'needs its own, separate decision.',
  inviter_already_recorded:
    'This friend already has an inviter. The only repair allowed is adding a missing inviter — moving a friend from one inviter to another is ruled out (owner decision on #2608).',
  no_change: 'That member is already recorded as this friend’s inviter.',
  self_referral: 'A member cannot be their own inviter.',
  cycle:
    'That would create a referral loop: the proposed inviter was themselves invited, directly or further up, by this friend.',
  chain_too_deep:
    `The proposed inviter has more than ${REFERRAL_CHAIN_WALK_LIMIT} members ` +
    'above them in their own invite chain, so we cannot confirm this repair ' +
    'would not create a referral loop. It is blocked; ask engineering to ' +
    'check that chain.',
  inviter_not_found: 'No member matches that inviter.',
  friend_merged:
    'This friend’s account was merged into another account, so it can no longer be given an inviter. Repair the account it was merged into instead.',
  inviter_merged:
    'That member’s account was merged into another account, so it cannot be recorded as an inviter. Name the account it was merged into instead.',
  merge_link_unresolved:
    'A member above the proposed inviter in their invite chain has an account ' +
    'merge we cannot follow, so we cannot confirm this repair would not ' +
    'create a referral loop. It is blocked; ask engineering to check that ' +
    'chain.',
};

export interface RepairPreview {
  friend: { id: string; username: string };
  current_inviter: { id: string; username: string } | null;
  proposed_inviter: { id: string; username: string } | null;
  /** Referral bonuses already credited for this friend, in points. */
  credited: { count: number; total: number };
  allowed: boolean;
  blocked: { code: RepairBlockCode; message: string } | null;
  effects: {
    /** Always 0: a repair pays nobody at the moment it is made. */
    pays_now: number;
    /** How many of the friend's future approved conversions can pay. */
    future_paying_conversions: number;
    summary: string[];
  };
}

const isObjectIdHex = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-fA-F0-9]{24}$/.test(value.trim());

const inviterOf = (user: RepairUser | null): string =>
  typeof user?.referred_by === 'string' ? user.referred_by.trim() : '';

const person = (user: RepairUser) => ({
  id: String(user._id),
  username: user.username ?? '',
});

/** The canonical bytes a record's hash covers, in a fixed field order. */
function canonical(record: Omit<RepairRecordDraft, 'hash'>): string {
  return JSON.stringify([
    record.seq,
    record.action,
    record.friend_id,
    record.from_inviter,
    record.to_inviter,
    record.actor_id,
    record.actor_label,
    record.reason,
    new Date(record.occurred_at).toISOString(),
    record.reverts,
    record.prev_hash,
  ]);
}

export function hashRepairRecord(
  record: Omit<RepairRecordDraft, 'hash'> & { hash?: string },
): string {
  return createHash('sha256').update(canonical(record)).digest('hex');
}

/**
 * Check a contiguous run of the chain, oldest first. Answers the `seq` of the
 * first record whose own hash or link to its predecessor does not hold.
 */
export function verifyRepairChain(
  records: readonly Omit<RepairRecord, 'id'>[],
): { valid: true } | { valid: false; brokenAt: number } {
  let previous: Omit<RepairRecord, 'id'> | null = null;
  for (const record of records) {
    const linkOk = previous
      ? record.prev_hash === previous.hash && record.seq === previous.seq + 1
      : true;
    if (!linkOk || hashRepairRecord(record) !== record.hash) {
      return { valid: false, brokenAt: record.seq };
    }
    previous = record;
  }
  return { valid: true };
}

/**
 * The shared loop guard (`referral-chain.ts`), read through this store so a
 * repair inside a transaction walks the same snapshot it writes into. Each
 * hop follows merge pointers, as the claim path's walk does, and a merge
 * link it cannot follow throws `MergedAccountUnresolvedError` (#9096).
 */
function walksBackTo(
  store: AttributionRepairStore,
  startId: string,
  targetId: string,
  session?: unknown,
) {
  return walkInviterChain(
    referredByReaderFrom((id) => store.readUser(id.toHexString(), session)),
    startId,
    targetId,
  );
}

export async function previewAttributionRepair(
  ctx: RepairContext,
  input: { friendId: string; inviterId: string },
  session?: unknown,
): Promise<RepairPreview> {
  if (!isObjectIdHex(input.friendId)) {
    throw new BadRequestException('That is not a member id.');
  }
  const friendId = input.friendId.trim();
  const friend = await ctx.store.readUser(friendId, session);
  if (!friend) throw new NotFoundException(`User ${friendId} not found`);

  const currentId = inviterOf(friend);
  const [current, credited] = await Promise.all([
    currentId ? ctx.store.readUser(currentId, session) : null,
    ctx.store.creditedForFriend(friendId, undefined, session),
  ]);

  const proposedId = isObjectIdHex(input.inviterId)
    ? input.inviterId.trim()
    : '';
  const proposed = proposedId
    ? await ctx.store.readUser(proposedId, session)
    : null;

  let code: RepairBlockCode | null = null;
  if (!proposed) code = 'inviter_not_found';
  else if (proposedId === friendId) code = 'self_referral';
  else if (currentId && currentId === proposedId) code = 'no_change';
  // A merged account is closed (#9096): the write would name it as the
  // inviter, or land on it as the friend. After `no_change`, so a repair
  // already in place still answers its retry.
  else if (hasMergePointer(friend)) code = 'friend_merged';
  else if (hasMergePointer(proposed)) code = 'inviter_merged';
  else if (credited.count > 0) code = 'rewards_already_credited';
  else if (currentId) code = 'inviter_already_recorded';
  else {
    // Fail closed: a walk that ran out of reads, or met a merge link it
    // cannot follow, is refused, not allowed.
    try {
      const chain = await walksBackTo(ctx.store, proposedId, friendId, session);
      if (chain === 'reaches') code = 'cycle';
      else if (chain === 'too_deep') code = 'chain_too_deep';
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      code = 'merge_link_unresolved';
    }
  }

  const allowed = code === null;
  const summary = allowed
    ? [
        `${proposed?.username || proposedId} becomes the recorded inviter of ${friend.username || friendId}.`,
        'No cash is paid now. Purchases already settled are not reopened.',
        `The inviter can earn on up to ${ctx.maxConversions > 0 ? ctx.maxConversions : 'unlimited'} of this friend's future approved purchases.`,
        'The friend appears in the inviter’s friend list, and both members’ credit scores may change.',
        ctx.queueJoinPoints
          ? 'Quest join points are queued for the inviter; the quest rules decide whether they score.'
          : 'Quest join points are not queued: the repair join-points switch is off.',
        'Undo stays possible only until the inviter has a referral bonus or quest points recorded for this friend.',
      ]
    : [];

  return {
    friend: person(friend),
    current_inviter: current
      ? person(current)
      : currentId
        ? { id: currentId, username: '' }
        : null,
    proposed_inviter: proposed ? person(proposed) : null,
    credited,
    allowed,
    blocked: code ? { code, message: BLOCK_MESSAGES[code] } : null,
    effects: {
      pays_now: 0,
      future_paying_conversions: allowed ? ctx.maxConversions : 0,
      summary,
    },
  };
}

function requireReason(reason: unknown): string {
  const trimmed = typeof reason === 'string' ? reason.trim() : '';
  if (trimmed.length < REPAIR_REASON_MIN) {
    throw new BadRequestException(
      `A reason of at least ${REPAIR_REASON_MIN} characters is required.`,
    );
  }
  if (trimmed.length > REPAIR_REASON_MAX) {
    throw new BadRequestException(
      `The reason must be ${REPAIR_REASON_MAX} characters or fewer.`,
    );
  }
  return trimmed;
}

function requireActor(actor: RepairActor): RepairActor {
  if (!actor?.id?.trim()) {
    throw new BadRequestException(
      'An attribution repair needs an identified operator.',
    );
  }
  const role = typeof actor.role === 'string' ? actor.role.trim() : '';
  return {
    id: actor.id.trim(),
    label: (actor.label || actor.id).trim(),
    ...(role ? { role } : {}),
  };
}

async function appendRecord(
  ctx: RepairContext,
  draft: Omit<RepairRecordDraft, 'seq' | 'prev_hash' | 'hash'>,
  session: unknown,
): Promise<RepairRecord> {
  const last = await ctx.store.lastRepair(session);
  const body = {
    ...draft,
    seq: (last?.seq ?? 0) + 1,
    prev_hash: last?.hash ?? null,
  };
  return ctx.store.insertRepair(
    { ...body, hash: hashRepairRecord(body) },
    session,
  );
}

export async function applyAttributionRepair(
  ctx: RepairContext,
  input: {
    friendId: string;
    inviterId: string;
    reason: string;
    actor: RepairActor;
  },
): Promise<{
  status: 'applied' | 'already_applied';
  repair: RepairRecord;
  /** Absent when the same repair was already in place. */
  join_points?: JoinPointsOutcome;
}> {
  const reason = requireReason(input.reason);
  const actor = requireActor(input.actor);

  return ctx.store.transaction(async (session) => {
    const preview = await previewAttributionRepair(ctx, input, session);

    /*
     * IDEMPOTENT. The same repair sent twice (a double click, a retried
     * request) finds its own earlier record still standing and answers it,
     * rather than refusing or writing a second record.
     */
    if (preview.blocked?.code === 'no_change') {
      const history = await ctx.store.listForFriend(preview.friend.id, session);
      const latest = history[history.length - 1];
      if (
        latest?.action === 'set' &&
        latest.to_inviter === preview.proposed_inviter?.id
      ) {
        return { status: 'already_applied' as const, repair: latest };
      }
    }
    if (!preview.allowed || !preview.proposed_inviter) {
      throw new ConflictException({
        code: preview.blocked?.code,
        message: preview.blocked?.message,
      });
    }

    const friendId = preview.friend.id;
    const inviterId = preview.proposed_inviter.id;
    const written = await ctx.store.setInviterIfUnset(
      friendId,
      inviterId,
      session,
    );
    if (!written) {
      throw new ConflictException({
        code: 'changed_concurrently',
        message:
          'This friend’s inviter changed while the repair was being made. Nothing was changed — reload and review it again.',
      });
    }

    const occurredAt = ctx.now();
    /*
     * D17: the inviter's join points, as the row every other rescue door
     * writes. After the member write and inside this transaction, so a row
     * can never name an inviter the repair did not record.
     */
    const joinPoints: JoinPointsOutcome = ctx.queueJoinPoints
      ? await ctx.store.queueJoinPoints(
          friendId,
          inviterId,
          occurredAt,
          session,
        )
      : 'off';
    const repair = await appendRecord(
      ctx,
      {
        action: 'set',
        friend_id: friendId,
        from_inviter: null,
        to_inviter: inviterId,
        actor_id: actor.id,
        actor_label: actor.label,
        reason,
        occurred_at: occurredAt,
        reverts: null,
      },
      session,
    );
    await ctx.store.appendActivity(
      {
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'referral.attribution_repaired',
        entity_type: 'user',
        entity_id: friendId,
        summary: `Recorded ${inviterId} as the inviter of ${friendId}`,
        metadata: {
          repair_id: repair.id,
          repair_seq: repair.seq,
          repair_hash: repair.hash,
          from_inviter: null,
          to_inviter: inviterId,
          reason,
          subject_ids: [friendId, inviterId],
          join_points: joinPoints,
          actor_role: actor.role ?? null,
        },
        occurred_at: occurredAt,
      },
      session,
    );
    return { status: 'applied' as const, repair, join_points: joinPoints };
  });
}

export async function undoAttributionRepair(
  ctx: RepairContext,
  input: { repairId: string; reason: string; actor: RepairActor },
): Promise<{ status: 'undone' | 'already_undone'; repair: RepairRecord }> {
  const reason = requireReason(input.reason);
  const actor = requireActor(input.actor);

  return ctx.store.transaction(async (session) => {
    const original = await ctx.store.findRepair(input.repairId, session);
    if (!original) throw new NotFoundException('That repair does not exist.');
    if (original.action !== 'set' || !original.to_inviter) {
      throw new BadRequestException('Only a repair can be undone.');
    }

    const existing = await ctx.store.findUndoOf(original.id, session);
    if (existing)
      return { status: 'already_undone' as const, repair: existing };

    const paid = await ctx.store.creditedForFriend(
      original.friend_id,
      original.to_inviter,
      session,
    );
    if (paid.count > 0) {
      throw new ConflictException({
        code: 'rewards_already_credited',
        message:
          // #3484 S2b (L4): every bonus on the friend counts here, paid, waiting or
          // voided, and the money is cash, not points.
          `The repaired inviter has ${paid.count} referral bonus(es) recorded ` +
          'for this friend (paid, waiting or voided). Undoing now would leave ' +
          'them attributed to a member who is no longer the inviter, so it is blocked.',
      });
    }

    if (
      await ctx.store.questPointsEarned(
        original.friend_id,
        original.to_inviter,
        session,
      )
    ) {
      throw new ConflictException({
        code: 'quest_points_earned',
        message:
          'The repaired inviter has quest points recorded for this friend. ' +
          'Undoing now would leave them with a member who is no longer the inviter, so it is blocked.',
      });
    }
    /*
     * An account event for the friend still in the quest outbox could be
     * paying the inviter at this moment, in a transaction this one cannot
     * see. Wait for it to settle; the points check above then sees its award.
     */
    if (await ctx.store.joinPointsUnsettled(original.friend_id, session)) {
      throw new ConflictException({
        code: 'join_points_unsettled',
        message:
          'The quest join points for this friend are still being settled. Nothing was changed. Try the undo again in a few minutes.',
      });
    }

    const restored = await ctx.store.restoreInviterIfStill(
      original.friend_id,
      original.to_inviter,
      original.from_inviter,
      session,
    );
    if (!restored) {
      throw new ConflictException({
        code: 'inviter_changed_since',
        message:
          'This friend’s inviter has changed since the repair, so undoing it would overwrite a newer attribution. Nothing was changed.',
      });
    }

    const occurredAt = ctx.now();
    const repair = await appendRecord(
      ctx,
      {
        action: 'undo',
        friend_id: original.friend_id,
        from_inviter: original.to_inviter,
        to_inviter: original.from_inviter,
        actor_id: actor.id,
        actor_label: actor.label,
        reason,
        occurred_at: occurredAt,
        reverts: original.id,
      },
      session,
    );
    await ctx.store.appendActivity(
      {
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'referral.attribution_repair_undone',
        entity_type: 'user',
        entity_id: original.friend_id,
        summary: `Undid inviter repair ${original.id} for ${original.friend_id}`,
        metadata: {
          repair_id: repair.id,
          repair_seq: repair.seq,
          repair_hash: repair.hash,
          reverts: original.id,
          from_inviter: original.to_inviter,
          to_inviter: original.from_inviter,
          reason,
          subject_ids: [original.friend_id, original.to_inviter],
          actor_role: actor.role ?? null,
        },
        occurred_at: occurredAt,
      },
      session,
    );
    return { status: 'undone' as const, repair };
  });
}
