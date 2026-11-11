import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import {
  type AuthPlatform,
  type AuthProviderAvailability,
  type AuthProviderId,
  IOS_EQUIVALENT_LOGIN_RULE_MESSAGE,
  isAuthPlatform,
  isAuthProviderId,
  violatesIosEquivalentLoginRule,
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  AuthProviderAvailabilityEntry,
  type AuthProviderAvailabilityEntryDocument,
} from './schemas/auth-provider-availability.schema';

@Injectable()
export class AuthProviderAvailabilityService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AuthProviderAvailabilityService.name);

  constructor(
    @InjectModel(AuthProviderAvailabilityEntry.name)
    private readonly entryModel: Model<AuthProviderAvailabilityEntryDocument>,
    private readonly activity: AdminActivityService,
  ) {}

  /**
   * Deferred so the process can bind its port before the first Mongo
   * round-trip, matching the offer index check.
   */
  onApplicationBootstrap(): void {
    void this.reportMarketIndexReadiness();
  }

  /**
   * Persist an admin edit to the matrix — the base matrix when `market` is
   * absent, or one market's overlay (M2, SEA expansion).
   *
   * Refuses rather than coerces: an admin who asked for an illegal iOS state
   * must be told which rule stopped them, not silently handed back a different
   * matrix than the one they saved.
   */
  async applyPatch(
    patch: AuthProviderAvailability,
    actor: AdminActor,
    market?: string,
  ): Promise<AuthProviderAvailability> {
    const marketCode = requireWriteMarketCode(market);
    const rows = await this.readRows();
    const base = buildMatrix(rows, undefined);

    // Evaluated against the RESULT of the save AS EACH MARKET'S USER RESOLVES
    // IT, never the delta. Switching Apple off is innocent on its own and is
    // the rejected configuration when Google is already live — the same
    // illegal state reached backwards. A base edit must also not push any
    // market's base⊕overlay resolution illegal, and a market edit is judged
    // on its own resolution.
    if (marketCode) {
      const overlay = buildMatrix(rows, marketCode);
      const resolved = mergeAvailability(
        base,
        mergeAvailability(overlay, patch),
      );
      if (resolved.ios && violatesIosEquivalentLoginRule(resolved.ios)) {
        throw new ConflictException(
          `${IOS_EQUIVALENT_LOGIN_RULE_MESSAGE} (market ${marketCode})`,
        );
      }
    } else {
      const nextBase = mergeAvailability(base, patch);
      if (nextBase.ios && violatesIosEquivalentLoginRule(nextBase.ios)) {
        throw new ConflictException(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
      }
      for (const existingMarket of distinctMarkets(rows)) {
        const resolved = mergeAvailability(
          nextBase,
          buildMatrix(rows, existingMarket),
        );
        if (resolved.ios && violatesIosEquivalentLoginRule(resolved.ios)) {
          throw new ConflictException(
            `${IOS_EQUIVALENT_LOGIN_RULE_MESSAGE} (market ${existingMarket})`,
          );
        }
      }
    }

    const cells = patchedCells(patch);
    await this.writeCells(cells, marketCode, actor.id);

    // After the write, so an audit row never claims a change that failed to
    // persist. A dropped row is a gap in history; a fabricated one is worse.
    const previous = marketCode ? buildMatrix(rows, marketCode) : base;
    for (const { platform, provider, enabled } of cells) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'auth_provider_availability.updated',
        entity_type: 'auth_provider_availability',
        entity_id: marketCode
          ? `${platform}.${provider}.${marketCode}`
          : `${platform}.${provider}`,
        summary: `${provider} on ${platform}${marketCode ? ` (market ${marketCode})` : ''} is now ${enabled ? 'enabled' : 'disabled'}`,
        metadata: {
          from: previous[platform]?.[provider] ?? null,
          to: enabled,
          ...(marketCode ? { market: marketCode } : {}),
        },
      });
    }

    return this.getMatrix(marketCode);
  }

  /**
   * The recorded opinions, as a matrix. Rows whose platform or provider is not
   * one this build knows are dropped rather than surfaced: they can only come
   * from a newer writer or a hand-edited document, and passing an unknown key
   * through would hand the caller something it cannot resolve.
   *
   * With a `market`, that market's overlay rows merge ON TOP of the base
   * matrix (M2) — absent still means "no opinion", resolved by the client
   * against compiled defaults. Without one, the base matrix alone: exactly
   * what every pre-market client keeps receiving.
   *
   * An empty collection yields `{}` — no opinion recorded anywhere.
   */
  async getMatrix(market?: string): Promise<AuthProviderAvailability> {
    const rows = await this.readRows();
    const marketCode = normalizeMarketCode(market);
    const base = buildMatrix(rows, undefined);
    if (!marketCode) {
      return base;
    }
    return mergeAvailability(base, buildMatrix(rows, marketCode));
  }

  /**
   * Every cell in the patch, or none of them (#1909).
   *
   * `bulkWrite` is ORDERED, so a collision on cell N used to leave cells
   * 1..N-1 committed and then throw: the admin saw an error AND a half-applied
   * matrix, which is exactly the ambiguous state the 4.8 rail above exists to
   * make unreachable. Pre-migration that collision is routine rather than
   * exotic — the legacy (platform, provider) unique index rejects the first
   * market row on any pair that already carries a base opinion.
   *
   * A transaction rather than `{ordered: false}` plus a compensating rollback:
   * this deployment already requires replica-set transactions for its other
   * privileged writes (admin point grants, admin invites, provisional score
   * projections), and a rollback Mongo performs cannot itself half-fail the
   * way a compensating write can.
   */
  private async writeCells(
    cells: PatchedCell[],
    marketCode: string | undefined,
    actorId: string,
  ): Promise<void> {
    if (cells.length === 0) return;

    const updatedAt = new Date();
    const operations = cells.map(({ platform, provider, enabled }) => ({
      updateOne: {
        // `market: null` matches base rows, whose field predates markets and
        // is simply absent — Mongo equality on null covers both.
        filter: { platform, provider, market: marketCode ?? null },
        update: mongoose.trusted({
          $set: {
            platform,
            provider,
            ...(marketCode ? { market: marketCode } : {}),
            enabled,
            updated_at: updatedAt,
            updated_by: actorId,
          },
        }),
        upsert: true,
      },
    }));

    const session = await this.entryModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        await this.entryModel.bulkWrite(operations, { session });
      });
    } finally {
      await session.endSession();
    }
  }

  /**
   * Say at boot whether `migrate:auth-provider-market-index` has run (#1909).
   *
   * Until it does, the first market overlay on a pair that already carries a
   * base opinion dies with an opaque E11000 on a save the operator had no
   * reason to expect would fail. One cheap index read turns that into a line in
   * the boot log naming the command that fixes it.
   *
   * Observed, never enforced. This collection also backs the UNAUTHENTICATED
   * sign-in read, so a fail-closed boot check would take the login screen down
   * over a defect that only affects market overlay writes.
   */
  async reportMarketIndexReadiness(): Promise<void> {
    try {
      const indexes = await this.entryModel.collection.indexes();
      const legacy = indexes.find(
        (index) => JSON.stringify(index.key) === LEGACY_UNIQUE_INDEX_KEY,
      );
      if (legacy) {
        this.logger.warn(
          `auth_provider_availability_market_index_pending legacy_index=${legacy.name} — market overlay writes can fail with E11000 until \`npm run migrate:auth-provider-market-index\` runs.`,
        );
        return;
      }
      this.logger.log('auth_provider_availability_market_index_ready');
    } catch (error) {
      // A diagnostic must never be the thing that breaks the boot.
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `auth_provider_availability_market_index_check_skipped: ${message}`,
      );
    }
  }

  private async readRows(): Promise<AvailabilityRow[]> {
    return (await this.entryModel.find().lean().exec()) as AvailabilityRow[];
  }
}

/**
 * The pre-market identity, which `scripts/migrate-auth-provider-availability-
 * market-index.ts` drops. Its survival IS the signal that the migration is
 * still outstanding.
 */
const LEGACY_UNIQUE_INDEX_KEY = JSON.stringify({ platform: 1, provider: 1 });

type AvailabilityRow = {
  platform?: unknown;
  provider?: unknown;
  market?: unknown;
  enabled?: unknown;
};

/** One cell the admin actually named: the unit both the write and audit use. */
type PatchedCell = {
  platform: AuthPlatform;
  provider: AuthProviderId;
  enabled: boolean;
};

/** Uppercase ISO-2, or undefined for blank/absent input. */
function normalizeMarketCode(market: unknown): string | undefined {
  if (typeof market !== 'string') return undefined;
  const code = market.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : undefined;
}

/**
 * The market a WRITE is scoped to, refusing anything unparseable (#1909).
 *
 * `normalizeMarketCode` spells "not a market code" and "no market at all" the
 * same way — undefined — so `?market=VNM` used to fall through to the BASE
 * branch and rewrite the matrix for EVERY market while the operator believed
 * they had scoped the edit to Vietnam. An ABSENT param still legitimately means
 * the base matrix; a param that is present must parse.
 *
 * Reads keep the lenient behaviour deliberately: `getMatrix` answers the
 * UNAUTHENTICATED sign-in GET, where an unrecognised market resolving to the
 * base matrix shows the global buttons and an error would block login.
 */
function requireWriteMarketCode(
  market: string | undefined,
): string | undefined {
  if (market === undefined) return undefined;
  const marketCode = normalizeMarketCode(market);
  if (!marketCode) {
    throw new BadRequestException(
      'market must be a two-letter ISO country code (for example TH or VN). Omit the parameter to edit the base matrix.',
    );
  }
  return marketCode;
}

function rowMarketCode(row: AvailabilityRow): string | undefined {
  return normalizeMarketCode(row.market);
}

/** Matrix from rows of ONE scope: base (undefined) or one market's overlay. */
function buildMatrix(
  rows: AvailabilityRow[],
  market: string | undefined,
): AuthProviderAvailability {
  const matrix: AuthProviderAvailability = {};
  for (const row of rows) {
    if (!isAuthPlatform(row.platform) || !isAuthProviderId(row.provider)) {
      continue;
    }
    if (rowMarketCode(row) !== market) {
      continue;
    }
    matrix[row.platform] = {
      ...matrix[row.platform],
      [row.provider]: row.enabled === true,
    };
  }
  return matrix;
}

function distinctMarkets(rows: AvailabilityRow[]): string[] {
  const markets: string[] = [];
  for (const row of rows) {
    const code = rowMarketCode(row);
    if (code && !markets.includes(code)) markets.push(code);
  }
  return markets;
}

/**
 * The cells a patch actually names, with unknown platform/provider keys and
 * non-boolean values dropped. The DTO validates the body, but this runs on the
 * value that reaches the write, so a future caller cannot smuggle a key past it.
 */
function patchedCells(patch: AuthProviderAvailability): PatchedCell[] {
  const cells: PatchedCell[] = [];

  for (const [platform, providers] of Object.entries(patch)) {
    if (!isAuthPlatform(platform) || !providers) continue;
    for (const [provider, enabled] of Object.entries(providers)) {
      if (!isAuthProviderId(provider) || typeof enabled !== 'boolean') continue;
      cells.push({ platform, provider, enabled });
    }
  }
  return cells;
}

/**
 * Per-platform shallow merge: an absent provider keeps its recorded opinion.
 *
 * The patch can be the transformed DTO (#5247): swc gives each nested platform
 * object an own `undefined` for every provider the body left out, and spreading
 * it would blank that provider's stored opinion in the merged view the iOS rail
 * judges. So the merge applies exactly the cells `patchedCells` writes (a
 * boolean the patch names) and nothing else.
 */
function mergeAvailability(
  current: AuthProviderAvailability,
  patch: AuthProviderAvailability,
): AuthProviderAvailability {
  const merged: AuthProviderAvailability = { ...current };
  for (const { platform, provider, enabled } of patchedCells(patch)) {
    merged[platform] = { ...merged[platform], [provider]: enabled };
  }
  return merged;
}
