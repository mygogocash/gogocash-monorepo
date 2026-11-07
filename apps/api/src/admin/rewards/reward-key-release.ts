import {
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types, type ClientSession, type Model } from 'mongoose';

import {
  ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
  ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
  type AdminV2RewardKeyRefusalCode,
} from '@gogocash/contracts';

import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import type { AdminActor } from '../activity/admin-activity.actor';
import {
  MEMBER_ACCOUNT_CLOSED,
  MEMBER_ACCOUNT_DISABLED,
  MEMBER_WALLET_FROZEN,
} from '../wallets/frozen-wallet-refusal';
import {
  ensureRewardKeyIndexes,
  type RewardKeyRefusal,
  type RewardKeyRefusalSource,
  type RewardKeyRelease,
} from './schemas/reward-key.schema';

/**
 * #5484 (founder answer 4 Nov 2026, option B): the two halves every reward
 * grant shares with the key release (`RewardKeyReleaseService`).
 *
 * - After a grant's transaction aborted on a refusal that is final for its
 *   key, `recordRewardKeyRefusal` writes the server's own record of the key,
 *   the member and the admin who asked (from the session). Best effort: it
 *   never throws, so the caller always gets the original refusal.
 * - Inside a grant's transaction, after its member lock,
 *   `assertRewardKeyOpen` refuses a key a money approver released, and a key
 *   the server recorded as refused for another member. A release locks the
 *   recorded member's row, so a grant for that member meets it there; a
 *   grant for any other member is refused by the record (#5484 review
 *   LOW-2). The later payout run, which pays a payout kept before any such
 *   record, checks only the release (`assertRewardKeyNotReleased`).
 */

/** The 409 code of a grant of a released key (allowlisted for the admin). */
export const REWARD_KEY_RELEASED = 'REWARD_KEY_RELEASED';
/** The 409 code of a grant of a key recorded as refused for another member. */
export const REWARD_KEY_HELD_FOR_ANOTHER_MEMBER =
  'REWARD_KEY_HELD_FOR_ANOTHER_MEMBER';

const logger = new Logger('RewardKeyRelease');

/** The single give's Idempotency-Key and a list row's key, after trimming. */
const KEY_TEXT = /^[A-Za-z0-9._:-]{1,128}$/;
const MEMBER_ID = /^[0-9a-f]{24}$/i;
/** `commitWalletAdjustment`'s 404 when its member lock matches no member. */
const WRITER_MEMBER_NOT_FOUND = /^User [0-9a-f]{24} not found$/i;

/** The key as the grant read it (trimmed), or null when it is not one. */
export function rewardKeyText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.trim();
  return KEY_TEXT.test(key) ? key : null;
}

function bodyOf(error: HttpException): Record<string, unknown> {
  const body = error.getResponse();
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>)
    : {};
}

/**
 * The refusal a grant records against its key, or null. Only refusals that
 * were answered after nothing was written and that stay true for the key:
 * the member's state (closed, disabled, merged, frozen, missing) and the
 * rules on the reward itself (the cap, a new compensation). Never a key
 * conflict (the key holds something), a released key, a refusal before the
 * key is read (role, actor header, head office, a switch, a malformed body),
 * and never an error that is not an HTTP refusal (a lost lock, a timeout, a
 * commit whose result is unknown), which may not be final.
 */
export function rewardKeyRefusalCode(
  error: unknown,
): AdminV2RewardKeyRefusalCode | null {
  if (!(error instanceof HttpException)) return null;
  const body = bodyOf(error);
  switch (body.code) {
    case MEMBER_ACCOUNT_CLOSED:
      return 'account_closed';
    // #5376: the single give's disabled account.
    case MEMBER_ACCOUNT_DISABLED:
      return 'account_disabled';
    case MEMBER_WALLET_FROZEN:
      return 'wallet_frozen';
    // `mergedAccountRefusal` (#4336) and `assertRewardWithinCap` (#3504 S0)
    // keep their codes private; these are the codes they send.
    case 'MEMBER_ACCOUNT_MERGED':
      return 'account_merged';
    case 'REWARD_OVER_CAP':
      return 'over_cap';
    case 'COMPENSATION_FROM_MEMBER_WALLET':
      return 'compensation';
    default:
      break;
  }
  if (
    error instanceof ConflictException &&
    body.message === MERGED_ACCOUNT_REFUSED_MESSAGE
  ) {
    return 'account_merged';
  }
  // The single give's missing member: `new HttpException({ message: 'User
  // not found' }, 400)` in withdraw.service.ts, before and under the lock.
  if (error.getStatus() === 400 && body.message === 'User not found') {
    return 'member_not_found';
  }
  if (
    error instanceof NotFoundException &&
    typeof body.message === 'string' &&
    WRITER_MEMBER_NOT_FOUND.test(body.message)
  ) {
    return 'member_not_found';
  }
  return null;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Records a refused reward key after the grant's transaction ended. Writes
 * only for a refusal `rewardKeyRefusalCode` names (or, from a list row, the
 * row's own code), a well-formed key and a 24-hex member id. One upsert that sets its fields only on insert, under the
 * unique index on the key: the first refusal's member and admin are kept for
 * good, whoever is refused later. Never throws.
 */
export async function recordRewardKeyRefusal(
  model: Model<RewardKeyRefusal> | undefined,
  input: {
    /** The single give's refusal, classified here. */
    error?: unknown;
    /** A list row's code, already a refusal code. */
    code?: AdminV2RewardKeyRefusalCode;
    key: unknown;
    user: unknown;
    actor: AdminActor;
    source: RewardKeyRefusalSource;
  },
): Promise<void> {
  const code = input.code ?? rewardKeyRefusalCode(input.error);
  if (code === null) return;
  const key = rewardKeyText(input.key);
  const user = typeof input.user === 'string' ? input.user.trim() : '';
  if (key === null || !MEMBER_ID.test(user)) return;
  if (!model) {
    logger.error(
      `#5484: a ${code} refusal was not recorded: the reward key store is not wired.`,
    );
    return;
  }
  try {
    await ensureRewardKeyIndexes(model);
    await model
      .updateOne(
        { idempotency_key: key },
        {
          $setOnInsert: {
            user_id: new Types.ObjectId(user.toLowerCase()),
            actor_id: input.actor.id,
            actor_label: input.actor.label,
            code,
            source: input.source,
            createdAt: new Date(),
          },
        },
        { upsert: true },
      )
      .exec();
  } catch (error) {
    // A racing refusal of the same key recorded it first: that one stands.
    if (isDuplicateKeyError(error)) return;
    logger.error(
      `#5484: a ${code} refusal was not recorded: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/**
 * Refuses a released key inside a grant's transaction, read after its member
 * lock (the row the release also locks). Fails closed: without the release
 * store nothing can prove the key is open, so the grant is refused.
 */
export async function assertRewardKeyNotReleased(
  model: Model<RewardKeyRelease> | undefined,
  key: string,
  session: ClientSession,
): Promise<void> {
  if (!model) {
    throw new ServiceUnavailableException(
      'Reward grants are unavailable: the reward key store is not wired. Nothing was credited.',
    );
  }
  const released = await model
    .findOne({ idempotency_key: key }, { _id: 1 }, { session })
    .lean()
    .exec();
  if (released) {
    throw new ConflictException({
      code: REWARD_KEY_RELEASED,
      message: ADMIN_V2_REWARD_KEY_RELEASED_MESSAGE,
    });
  }
}

/**
 * Every reward grant's check, inside its transaction and after its member
 * lock: the key is not released (`assertRewardKeyNotReleased`), and the
 * server's refusal record for the key, if any, names this member.
 *
 * Why the second check (#5484 review LOW-2): a release proves the key holds
 * nothing for any member, but it locks only the recorded member's row. A
 * grant of the same key for another member locks another row, so the two
 * would not meet. Reading the record here refuses that grant instead. The
 * record is written before any release of the key can start and is never
 * removed, so a grant whose snapshot already sees it cannot race a release.
 * What is left: a grant for another member whose transaction began before
 * the key's first refusal was recorded, and that commits after a whole
 * release of that key. It needs one key sent for two members, which no
 * admin page does, and a refusal plus an approver's release inside one
 * grant transaction.
 *
 * A replay never reaches this: every grant answers a key that already paid
 * before it locks the member. Fails closed without either store.
 */
export async function assertRewardKeyOpen(
  stores: {
    releases: Model<RewardKeyRelease> | undefined;
    refusals: Model<RewardKeyRefusal> | undefined;
  },
  key: string,
  memberId: string | Types.ObjectId,
  session: ClientSession,
): Promise<void> {
  await assertRewardKeyNotReleased(stores.releases, key, session);
  if (!stores.refusals) {
    throw new ServiceUnavailableException(
      'Reward grants are unavailable: the reward key store is not wired. Nothing was credited.',
    );
  }
  const refusal = (await stores.refusals
    .findOne({ idempotency_key: key }, { user_id: 1 }, { session })
    .lean()
    .exec()) as { user_id?: unknown } | null;
  if (
    refusal &&
    String(refusal.user_id).toLowerCase() !== String(memberId).toLowerCase()
  ) {
    throw new ConflictException({
      code: REWARD_KEY_HELD_FOR_ANOTHER_MEMBER,
      message: ADMIN_V2_REWARD_KEY_OTHER_MEMBER_MESSAGE,
    });
  }
}
