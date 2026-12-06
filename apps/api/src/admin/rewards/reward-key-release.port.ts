import type { ClientSession } from 'mongoose';

import type { AdminV2RewardKeyRefusalCode } from '@gogocash/contracts';

import type { RewardKeyRefusalSource } from './schemas/reward-key.schema';

/**
 * RewardKeyReleasePort: the data-access port of the reward key store
 * (#5484; #6405 Part 15a). Two collections, both kept for good:
 *
 * - **refusals** (`reward_key_refusals`): the server's record of a refused
 *   reward key, the first refusal only, unique on the key;
 * - **releases** (`reward_key_releases`): a key a money approver released,
 *   unique on the key.
 *
 * `reward-key-release.ts` reads and writes them only through this port. Its
 * callers (the single give, the list give, the payout run and the wallet
 * credit) still hand it the two Mongoose models they hold, and it wraps them
 * in `MongoRewardKeyReleaseAdapter`; each caller injects the port in its own
 * Part. Every adapter runs `reward-key-release.port.contract.ts`.
 *
 * Nothing here holds or moves money: a refusal record names a key, a member
 * and an admin, never an amount.
 *
 * `session` on the two reads is the grant's own open MongoDB transaction, read
 * after its member lock. It is a bridge, as `AdminActivityPort`'s
 * `idleSession` is: every grant still opens that transaction itself, so the
 * read crosses as the session the grant holds, and becomes a
 * `TransactionToken` when the grants move onto `TransactionPort`.
 *
 * No method returns a store type or logs. A store failure rejects: no read
 * answers "not released" or "no refusal" for a database that is down.
 */

/** A refused reward key, as the grant classified it after its transaction ended. */
export type RewardKeyRefusalRecord = {
  /** The key, trimmed and well formed (`rewardKeyText`). */
  key: string;
  /** The member the refused send named: 24 hex characters, in any case. */
  userId: string;
  /** The admin who sent it, from the session. */
  actorId: string;
  actorLabel: string;
  code: AdminV2RewardKeyRefusalCode;
  source: RewardKeyRefusalSource;
};

/** A key's refusal record as stored, read for its member only. */
export type RewardKeyRefusalHolder = { _id?: unknown; user_id?: unknown };

export abstract class RewardKeyReleasePort {
  /**
   * Records `refusal` under its key once, for good: the first refusal's
   * member, admin, code, source and time are kept, whoever is refused later.
   * The record is stamped with the time it is written, and the store's
   * unique key on the refusals is in place before the first record is
   * written. `'recorded'` when this call stored the record; `'kept'` when the
   * key already had one (a racing refusal's included), which changes nothing.
   * The MongoDB adapter, as main, also answers `'kept'`, with nothing
   * recorded, when the unique key cannot be built over duplicate keys already
   * stored (#7845 L2). Rejects on any other store failure.
   */
  abstract recordRefusal(
    refusal: RewardKeyRefusalRecord,
  ): Promise<'recorded' | 'kept'>;

  /**
   * Whether a money approver released `key`, read in `session`: a release
   * written earlier in the same transaction counts, one another transaction
   * has not committed does not.
   */
  abstract isReleased(key: string, session: ClientSession): Promise<boolean>;

  /**
   * The refusal record of `key`, read in `session`, with its member
   * (`user_id`, as stored) and no other field but its id; null when the key
   * has none.
   */
  abstract findRefusalHolder(
    key: string,
    session: ClientSession,
  ): Promise<RewardKeyRefusalHolder | null>;
}
