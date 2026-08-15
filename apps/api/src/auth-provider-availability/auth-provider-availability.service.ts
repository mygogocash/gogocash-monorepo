import { ConflictException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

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
export class AuthProviderAvailabilityService {
  constructor(
    @InjectModel(AuthProviderAvailabilityEntry.name)
    private readonly entryModel: Model<AuthProviderAvailabilityEntryDocument>,
    private readonly activity: AdminActivityService,
  ) {}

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
    const marketCode = normalizeMarketCode(market);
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
    const updatedAt = new Date();
    const operations = cells.map(({ platform, provider, enabled }) => ({
      updateOne: {
        // `market: null` matches base rows, whose field predates markets and
        // is simply absent — Mongo equality on null covers both.
        filter: { platform, provider, market: marketCode ?? null },
        update: {
          $set: {
            platform,
            provider,
            ...(marketCode ? { market: marketCode } : {}),
            enabled,
            updated_at: updatedAt,
            updated_by: actor.id,
          },
        },
        upsert: true,
      },
    }));

    if (operations.length > 0) {
      await this.entryModel.bulkWrite(operations);
    }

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

  private async readRows(): Promise<AvailabilityRow[]> {
    return (await this.entryModel.find().lean().exec()) as AvailabilityRow[];
  }
}

type AvailabilityRow = {
  platform?: unknown;
  provider?: unknown;
  market?: unknown;
  enabled?: unknown;
};

/** Uppercase ISO-2, or undefined for blank/absent input. */
function normalizeMarketCode(market: unknown): string | undefined {
  if (typeof market !== 'string') return undefined;
  const code = market.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : undefined;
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
function patchedCells(patch: AuthProviderAvailability): Array<{
  platform: AuthPlatform;
  provider: AuthProviderId;
  enabled: boolean;
}> {
  const cells: Array<{
    platform: AuthPlatform;
    provider: AuthProviderId;
    enabled: boolean;
  }> = [];

  for (const [platform, providers] of Object.entries(patch)) {
    if (!isAuthPlatform(platform) || !providers) continue;
    for (const [provider, enabled] of Object.entries(providers)) {
      if (!isAuthProviderId(provider) || typeof enabled !== 'boolean') continue;
      cells.push({ platform, provider, enabled });
    }
  }
  return cells;
}

/** Per-platform shallow merge — an absent provider keeps its recorded opinion. */
function mergeAvailability(
  current: AuthProviderAvailability,
  patch: AuthProviderAvailability,
): AuthProviderAvailability {
  const merged: AuthProviderAvailability = { ...current };
  for (const platform of Object.keys(patch) as AuthPlatform[]) {
    merged[platform] = { ...current[platform], ...patch[platform] };
  }
  return merged;
}
