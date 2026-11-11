import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  HOME_LAYOUT_MUST_NAME_EVERY_MODULE_MESSAGE,
  isCompleteHomeLayout,
  resolveHomeLayout,
  type HomeLayoutModule,
  type HomeLayoutModuleLike,
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  assertInScope,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import { CountriesService } from '../countries/countries.service';
import { ReplaceHomeLayoutDto } from './dto/replace-home-layout.dto';
import {
  HomeLayoutEntry,
  type HomeLayoutDocument,
} from './schemas/home-layout.schema';

export type HomeLayoutView = {
  market: string | null;
  modules: HomeLayoutModule[];
  source: 'compiled' | 'recorded';
  updated_at?: Date;
  updated_by?: string;
};

/**
 * What `GET /home-layout` (no login) may carry. `updated_by` is the admin id
 * of the last editor and `updated_at` is admin bookkeeping; both stay on the
 * admin view. The app reads only `modules`.
 */
export type PublicHomeLayoutView = Pick<
  HomeLayoutView,
  'market' | 'modules' | 'source'
>;

type StoredLayout = {
  market?: unknown;
  modules?: unknown;
  updated_at?: unknown;
  updated_by?: unknown;
};

@Injectable()
export class HomeLayoutService {
  constructor(
    @InjectModel(HomeLayoutEntry.name)
    private readonly entryModel: Model<HomeLayoutDocument>,
    private readonly activity: AdminActivityService,
    private readonly countries: CountriesService,
  ) {}

  /**
   * The layout a signed-out device reads. Deliberately does NOT catch: a
   * Mongo failure here means the state is unknown, and the client already
   * fail-closes to the compiled Thailand order. Swallowing would turn a
   * database blip into a fabricated "hide everything" that looks
   * authoritative.
   *
   * An unrecognised `?market=` resolves to the compiled default, never to
   * the home market's overlay.
   */
  async getPublicLayout(market?: string): Promise<PublicHomeLayoutView> {
    const code = knownQueryMarket(market);
    if (!code) {
      return {
        market: null,
        modules: resolveHomeLayout([]),
        source: 'compiled',
      };
    }
    const view = await this.readMarket(code);
    return {
      market: view.market,
      modules: view.modules,
      source: view.source,
    };
  }

  async getAdminLayout(market?: string): Promise<HomeLayoutView> {
    const code = knownQueryMarket(market);
    if (!code) {
      throw new BadRequestException(
        'Name a market. An unscoped read would hide which country this layout belongs to.',
      );
    }
    return this.readMarket(code);
  }

  /**
   * Replace-set. The posted array IS the new layout; missing catalog
   * members are refused rather than silently filled, so a half-save cannot
   * drop a module the operator did not mean to hide.
   *
   * #5650: rank is not scope. The layout is one country's own record, so an
   * admin replaces it only in the countries assigned to them (a region lead
   * in the region's; head office in every country). Checked first, before the
   * registry or any row is read, saved or logged: a missing or malformed scope
   * is refused, never read as head office, and a country outside the admin's
   * is refused with the shared out-of-scope 403.
   */
  async replace(
    dto: ReplaceHomeLayoutDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<HomeLayoutView> {
    requireAdminGeoAccess(access);
    assertInScope([dto.market], access.countrySet);
    await this.countries.assertRegistered(dto.market);
    if (!isCompleteHomeLayout(dto.modules)) {
      throw new BadRequestException(HOME_LAYOUT_MUST_NAME_EVERY_MODULE_MESSAGE);
    }

    const modules = dto.modules.map((row) => ({
      id: row.id,
      state: row.state,
    }));
    const updatedAt = new Date();

    await this.entryModel.updateOne(
      { market: dto.market },
      {
        $set: {
          market: dto.market,
          modules,
          updated_at: updatedAt,
          updated_by: actor.id,
        },
      },
      { upsert: true },
    );

    await this.activity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'home_layout.updated',
      entity_type: 'market_home_layout',
      entity_id: dto.market,
      summary: `${dto.market} home layout is now ${modules
        .map((row) => `${row.id}:${row.state}`)
        .join(', ')}`,
      metadata: {
        market: dto.market,
        modules,
      },
    });

    return this.readMarket(dto.market);
  }

  private async readMarket(market: string): Promise<HomeLayoutView> {
    const doc = (await this.entryModel
      .findOne({ market })
      .lean()
      .exec()) as StoredLayout | null;
    const stored = Array.isArray(doc?.modules)
      ? (doc.modules as HomeLayoutModuleLike[])
      : [];
    const recorded = stored.length > 0;
    return {
      market,
      modules: resolveHomeLayout(stored),
      source: recorded ? 'recorded' : 'compiled',
      updated_at: doc?.updated_at instanceof Date ? doc.updated_at : undefined,
      updated_by:
        typeof doc?.updated_by === 'string' ? doc.updated_by : undefined,
    };
  }
}

function knownQueryMarket(market: string | undefined): string | null {
  if (typeof market !== 'string') return null;
  const code = market.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}
