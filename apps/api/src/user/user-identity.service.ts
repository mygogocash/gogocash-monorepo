import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  PARTNER_REATTRIBUTOR,
  type PartnerReattributor,
} from './partner-reattributor.port';
import {
  UserIdentityPort,
  type UserIdentityListRow,
  type UserIdentityOwner,
} from './user-identity.port';

/**
 * How to canonicalise each supported provider's external identity string
 * before it hits the collection. Wallet addresses must be lowercased so an
 * `0xABC` link and a later `0xabc` lookup arbitrate on the same key. LINE /
 * Telegram / social ids are trusted as issued by the provider.
 */
function canonicalizeExternal(provider: string, external: string): string {
  const trimmed = String(external ?? '').trim();
  if (!trimmed) return trimmed;
  switch (provider) {
    case 'minipay':
      return trimmed.toLowerCase();
    default:
      return trimmed;
  }
}

export interface LinkUserIdentityInput {
  user_id: Types.ObjectId;
  provider: string;
  external_user_id: string;
  verified_by?: string;
  metadata?: Record<string, unknown> & { role?: 'signer' | 'account' };
}

export interface ReleaseUserIdentityInput {
  user_id: Types.ObjectId;
  provider: string;
  external_user_id: string;
}

/**
 * Union of `User` shape keys this service dual-writes from. Kept as a loose
 * partial so a partially-hydrated Mongoose document is accepted without a
 * dependency cycle on `User`.
 */
export interface DualWriteableUser {
  _id: Types.ObjectId | string;
  address?: string;
  id_line?: string;
  id_telegram?: string;
  id_google?: string;
  id_facebook?: string;
}

/**
 * Column-to-provider mapping consumed by {@link UserIdentityService.dualWriteFromUserColumns}.
 * Kept in one place so a new social column can be onboarded in ONE spot rather
 * than scattered across auth paths. Order is stable so the backfill emits the
 * same rows every time (helps assertion-based tests + audit diffs).
 */
const DUAL_WRITE_COLUMN_MAP: ReadonlyArray<{
  column: keyof Omit<DualWriteableUser, '_id'>;
  provider: string;
}> = [
  { column: 'address', provider: 'minipay' },
  { column: 'id_line', provider: 'line' },
  { column: 'id_telegram', provider: 'telegram' },
  { column: 'id_google', provider: 'google' },
  { column: 'id_facebook', provider: 'facebook' },
];

/**
 * The single write seam for the `user_identities` collection (#1060 Phase 4).
 *
 * The database — not this service — arbitrates the "one active pair per
 * provider" invariant via {@link USER_IDENTITY_UNIQUE_INDEX}. This layer just
 * turns the resulting duplicate-key error into a `ConflictException` and
 * short-circuits the idempotent "same user re-linking their own identity"
 * case so it doesn't need to burn a database write.
 */
@Injectable()
export class UserIdentityService {
  private readonly logger = new Logger(UserIdentityService.name);

  constructor(
    private readonly identities: UserIdentityPort,
    /**
     * Optional partner re-attribution hook (#1060 Phase 6). PartnerModule
     * registers a concrete implementation under `PARTNER_REATTRIBUTOR`; when
     * absent (e.g. an isolated user test), this port is `null` and `link()`
     * behaves as it did pre-Phase-6.
     */
    @Optional()
    @Inject(PARTNER_REATTRIBUTOR)
    private readonly partnerReattributor: PartnerReattributor | null = null,
  ) {}

  /**
   * Grant `user_id` ownership of `(provider, external_user_id)`.
   *
   * Idempotent when the exact same active grant already points at the same
   * user; refuses (ConflictException) when a DIFFERENT user currently owns
   * the pair. Historical released rows are ignored — the partial unique index
   * on `released: false` guarantees they don't collide.
   */
  async link(input: LinkUserIdentityInput): Promise<UserIdentityOwner> {
    const external = canonicalizeExternal(
      input.provider,
      input.external_user_id,
    );
    if (!external) {
      throw new ConflictException(
        'Cannot link an empty external identity to a user account.',
      );
    }

    const existingActive = await this.identities.findActive(
      input.provider,
      external,
    );
    if (existingActive) {
      // Same-user relink: nothing to do, return the row we already have.
      if (String(existingActive.user_id) === String(input.user_id)) {
        return existingActive;
      }
      throw new ConflictException(
        'This identity is already linked to another GoGoCash member.',
      );
    }

    const saved = await this.identities.insertActive({
      user_id: input.user_id,
      provider: input.provider,
      external_user_id: external,
      linked_at: new Date(),
      ...(input.verified_by ? { verified_by: input.verified_by } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
    if (saved === 'duplicate') {
      // Concurrent grant lost the race to the unique index, same shape as
      // if we'd read the existing row above.
      throw new ConflictException(
        'This identity is already linked to another GoGoCash member.',
      );
    }

    // Best-effort partner re-attribution (#1060 Phase 6). Any error here is
    // swallowed: the identity link is the primary invariant and must never
    // fail sign-in because a downstream partner scan hiccupped. See
    // partner-reattributor.port.ts for the contract.
    if (this.partnerReattributor) {
      try {
        await this.partnerReattributor.reattributeQuarantined({
          userId: input.user_id,
          provider: input.provider,
          externalUserId: external,
        });
      } catch (error) {
        this.logger.warn(
          `Partner re-attribution failed for userRef=${String(input.user_id).slice(-6)} provider=${input.provider}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    return saved;
  }

  /**
   * Flip the active row on `(provider, external_user_id)` to released. No-op
   * if the row does not currently exist as active (releasing something the
   * caller does not own is intentionally silent — the state matches).
   */
  async release(input: ReleaseUserIdentityInput): Promise<void> {
    const external = canonicalizeExternal(
      input.provider,
      input.external_user_id,
    );
    if (!external) return;
    await this.identities.releaseActive({
      user_id: input.user_id,
      provider: input.provider,
      external_user_id: external,
      released_at: new Date(),
    });
  }

  /**
   * Resolve the CURRENT owner of `(provider, external_user_id)`, or `null`.
   * Released rows are never returned — the point of the collection is to make
   * that "released vs active" distinction unambiguous.
   */
  async findByProviderExternal(
    provider: string,
    externalUserId: string,
  ): Promise<UserIdentityOwner | null> {
    const external = canonicalizeExternal(provider, externalUserId);
    if (!external) return null;
    return this.identities.findActive(provider, external);
  }

  /**
   * List every active identity owned by a user. `released: false` by default;
   * callers can opt into audit views by passing `{ includeReleased: true }`.
   */
  async listForUser(
    userId: Types.ObjectId | string,
    options: { includeReleased?: boolean } = {},
  ): Promise<UserIdentityListRow[]> {
    return this.identities.listForUser(
      userId,
      options.includeReleased === true,
    );
  }

  /**
   * #4644: account erasure removes every `user_identities` row of the member,
   * active and released. The rows hold the wallet, LINE, Telegram, Google and
   * Facebook ids the erasure removes from the account itself, and an active
   * row kept its pair claimed (`uniq_user_identity`): with the read canary on,
   * a MiniPay sign-in by that wallet found the erased account, and the wallet
   * could never register again. Deleted rather than released, because a
   * released row still names the wallet next to the erased account, nothing
   * reads released rows, and the money history keeps its own copy
   * (`withdraws`, partner event receipts). A re-run deletes nothing more.
   *
   * `user_id` is a Mixed path (#2867, `mixed-object-id-paths.ts`) that
   * Mongoose does not cast, so both stored forms are matched. Store errors
   * propagate on purpose: the erasure then skips the anonymizing write and
   * retries the account on its next run.
   */
  async purgeForUser(userId: Types.ObjectId): Promise<{ identities: number }> {
    const identities = await this.identities.purgeForUser(userId);
    return { identities };
  }

  /**
   * Mint identity rows from the identity COLUMNS a legacy `User` document
   * already carries. Deliberately additive:
   *
   * - Empty / whitespace-only columns are skipped.
   * - `User` columns are NEVER unset here. Reads stay authoritative on the
   *   column until the customer-app cutover, and this pass just makes sure
   *   the collection is in sync.
   * - Idempotent by construction: re-running links a row the caller already
   *   owns, which the DB accepts and the service short-circuits.
   *
   * Individual per-column ConflictException failures are logged and skipped
   * so ONE contested identity does not block dual-writing the remaining
   * providers. Non-conflict errors bubble up (network / storage failure).
   */
  async dualWriteFromUserColumns(user: DualWriteableUser): Promise<void> {
    if (!user?._id) return;
    const userId =
      user._id instanceof Types.ObjectId
        ? user._id
        : new Types.ObjectId(String(user._id));

    for (const mapping of DUAL_WRITE_COLUMN_MAP) {
      const raw = user[mapping.column];
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (!trimmed) continue;

      try {
        await this.link({
          user_id: userId,
          provider: mapping.provider,
          external_user_id: trimmed,
        });
      } catch (error) {
        if (error instanceof ConflictException) {
          // Another user actively owns this identity in the collection —
          // meaning either the User document is stale or a takeover attempt.
          // Don't block dual-writing the other columns; leave reconciliation
          // to the backfill audit.
          this.logger.warn(
            `Skipping dual-write for userRef=${String(userId).slice(-6)} provider=${mapping.provider}: identity is already active on another account`,
          );
          continue;
        }
        throw error;
      }
    }
  }
}
