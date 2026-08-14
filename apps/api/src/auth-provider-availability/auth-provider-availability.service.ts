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
   * Persist an admin edit to the matrix.
   *
   * Refuses rather than coerces: an admin who asked for an illegal iOS state
   * must be told which rule stopped them, not silently handed back a different
   * matrix than the one they saved.
   */
  async applyPatch(
    patch: AuthProviderAvailability,
    actor: AdminActor,
  ): Promise<AuthProviderAvailability> {
    const current = await this.getMatrix();
    const next = mergeAvailability(current, patch);

    // Evaluated against the RESULT of the save, never the delta. Switching
    // Apple off is innocent on its own and is the rejected configuration when
    // Google is already live — the same illegal state reached backwards.
    if (next.ios && violatesIosEquivalentLoginRule(next.ios)) {
      throw new ConflictException(IOS_EQUIVALENT_LOGIN_RULE_MESSAGE);
    }

    const cells = patchedCells(patch);
    const updatedAt = new Date();
    const operations = cells.map(({ platform, provider, enabled }) => ({
      updateOne: {
        filter: { platform, provider },
        update: {
          $set: {
            platform,
            provider,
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
    for (const { platform, provider, enabled } of cells) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'auth_provider_availability.updated',
        entity_type: 'auth_provider_availability',
        entity_id: `${platform}.${provider}`,
        summary: `${provider} on ${platform} is now ${enabled ? 'enabled' : 'disabled'}`,
        metadata: {
          from: current[platform]?.[provider] ?? null,
          to: enabled,
        },
      });
    }

    return next;
  }

  /**
   * The recorded opinions, as a matrix. Rows whose platform or provider is not
   * one this build knows are dropped rather than surfaced: they can only come
   * from a newer writer or a hand-edited document, and passing an unknown key
   * through would hand the caller something it cannot resolve.
   *
   * An empty collection yields `{}` — no opinion recorded anywhere — which is
   * what every consumer resolves against its compiled defaults.
   */
  async getMatrix(): Promise<AuthProviderAvailability> {
    const rows = (await this.entryModel.find().lean().exec()) as Array<{
      platform?: unknown;
      provider?: unknown;
      enabled?: unknown;
    }>;

    const matrix: AuthProviderAvailability = {};
    for (const row of rows) {
      if (!isAuthPlatform(row.platform) || !isAuthProviderId(row.provider)) {
        continue;
      }
      matrix[row.platform] = {
        ...matrix[row.platform],
        [row.provider]: row.enabled === true,
      };
    }
    return matrix;
  }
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
