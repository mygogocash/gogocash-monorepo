import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  APP_CHROME_LAUNCH_SEED,
  QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE,
  isKnownChromeDestination,
  resolveAppChrome,
  resolveAppChromeMatrix,
  resolveFeatureBadge,
  violatesQuestTabRequiresQuestFeature,
  type AppChromeFeatureBadge,
  type AppChromeFeatureKey,
  type AppChromeMatrix,
  type AppChromeRowLike,
  type AppChromeSlot,
  type ResolvedAppChrome,
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  assertInScope,
  requireAdminGeoAccess,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import { CountriesService } from '../countries/countries.service';
import { UpdateAppChromeDto } from './dto/update-app-chrome.dto';
import {
  AppChromeEntry,
  type AppChromeEntryDocument,
} from './schemas/app-chrome.schema';

export const APP_CHROME_SEED_ACTOR = 'seed:app-chrome';

/** A recorded row as the admin panel displays it — state plus provenance. */
export type AppChromeRecord = {
  market: string;
  slot: string;
  destination: string;
  badge?: AppChromeFeatureBadge;
  updated_at?: Date;
  updated_by?: string;
};

export type AppChromeView = {
  /** Resolved chrome of every known market — what the app will draw. */
  chrome: AppChromeMatrix;
  /** The rows actually recorded, so the panel can show what is explicit. */
  recorded: AppChromeRecord[];
};

export type PublicAppChrome = ResolvedAppChrome & {
  /** Uppercase ISO-2, or null when the query did not name a known market. */
  market: string | null;
};

type StoredRow = AppChromeRowLike & {
  updated_at?: unknown;
  updated_by?: unknown;
};

@Injectable()
export class AppChromeService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AppChromeService.name);

  constructor(
    @InjectModel(AppChromeEntry.name)
    private readonly entryModel: Model<AppChromeEntryDocument>,
    private readonly activity: AdminActivityService,
    private readonly countries: CountriesService,
  ) {}

  /**
   * Deferred so the process can bind its port before the first Mongo
   * round-trip, matching the offer index check.
   */
  onApplicationBootstrap(): void {
    void this.seedLaunchFavorites();
  }

  /**
   * Write the launch overlay for markets that must not lead with Quest, but
   * only when that cell is still absent. An operator who later switches PH
   * back to Quest must not have the next boot undo them.
   *
   * `$setOnInsert` rather than a find-then-create: two boots racing on an
   * empty collection converge on the same row, and a unique index collision
   * cannot overwrite a recorded opinion.
   */
  async seedLaunchFavorites(): Promise<void> {
    try {
      const updatedAt = new Date();
      for (const [market, destination] of Object.entries(
        APP_CHROME_LAUNCH_SEED,
      )) {
        await this.entryModel.updateOne(
          { market, slot: 'bottom_nav_4' },
          {
            $setOnInsert: {
              market,
              slot: 'bottom_nav_4',
              destination,
              updated_at: updatedAt,
              updated_by: APP_CHROME_SEED_ACTOR,
            },
          },
          { upsert: true },
        );
      }
      this.logger.log('app_chrome_launch_seed_ready');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`app_chrome_launch_seed_skipped: ${message}`);
    }
  }

  /**
   * The chrome a signed-out device (or a region-picker visitor) reads.
   *
   * Deliberately does NOT catch. A Mongo failure here means the state is
   * unknown, and the client already fail-closes to the compiled default —
   * swallowing would turn a database blip into a fabricated Quest answer
   * that looks authoritative.
   *
   * An unrecognised `?market=` resolves to the compiled default, never to
   * the home market's overlay.
   */
  async getPublicChrome(market?: string): Promise<PublicAppChrome> {
    return publicChromeOf(await this.readRows(), market);
  }

  /**
   * #4921: the same public chrome, from one read bounded at `maxTimeMS`,
   * for any market. A server check can start this read before it knows the
   * caller's market and resolve it after. Like `getPublicChrome`, it does
   * not catch: a failed or timed-out read throws.
   */
  async readPublicChrome(options: {
    maxTimeMS: number;
  }): Promise<(market?: string) => PublicAppChrome> {
    const rows = await this.readRows(options.maxTimeMS);
    return (market) => publicChromeOf(rows, market);
  }

  /** Resolved chrome plus recorded rows — the admin panel's view. */
  async getView(): Promise<AppChromeView> {
    const rows = await this.readRows();
    const { countries } = await this.countries.list();
    return {
      chrome: resolveAppChromeMatrix(
        rows,
        countries.map((country) => country.iso2),
      ),
      recorded: rows.flatMap((row) => {
        if (
          typeof row.market !== 'string' ||
          !isKnownChromeDestination(row.slot, row.destination)
        ) {
          return [];
        }
        const badge =
          typeof row.badge === 'string'
            ? resolveFeatureBadge(String(row.destination), row.badge)
            : undefined;
        return [
          {
            market: row.market,
            slot: String(row.slot),
            destination: String(row.destination),
            ...(badge && badge !== 'none' ? { badge } : {}),
            updated_at:
              row.updated_at instanceof Date ? row.updated_at : undefined,
            updated_by:
              typeof row.updated_by === 'string' ? row.updated_by : undefined,
          },
        ];
      }),
    };
  }

  /**
   * Record one market's chrome. Named cells only.
   *
   * #5650: rank is not scope. The change is one country's own record, so an
   * admin makes it only in the countries assigned to them (a region lead in
   * the region's; head office in every country). Checked first, before the
   * registry or any row is read, saved or logged: a missing or malformed scope
   * is refused, never read as head office, and a country outside the admin's
   * is refused with the shared out-of-scope 403.
   *
   * Refuses a Quest tab while GoGoQuest is off (409). An empty edit (no
   * tab, no feature, no density) is 400 — it would write an audit row for
   * nothing.
   */
  async applyPatch(
    dto: UpdateAppChromeDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<AppChromeView> {
    requireAdminGeoAccess(access);
    assertInScope([dto.market], access.countrySet);
    await this.countries.assertRegistered(dto.market);
    const previous = resolveAppChrome(await this.readRows(), dto.market);
    const cells = patchedCells(dto, previous);
    if (cells.length === 0) {
      throw new BadRequestException(
        'Name at least one of bottom_nav_4, features, feature_badges, or mobile_density. An empty edit would record an audit row for a change that did not happen.',
      );
    }

    const nextTab = dto.bottom_nav_4 ?? previous.bottom_nav_4;
    const nextQuest = dto.features?.quest ?? previous.features.quest;
    if (violatesQuestTabRequiresQuestFeature(nextTab, nextQuest)) {
      throw new ConflictException(QUEST_TAB_REQUIRES_QUEST_FEATURE_MESSAGE);
    }

    const updatedAt = new Date();
    for (const cell of cells) {
      await this.entryModel.updateOne(
        { market: dto.market, slot: cell.slot },
        {
          $set: {
            market: dto.market,
            slot: cell.slot,
            destination: cell.destination,
            badge: cell.badge,
            updated_at: updatedAt,
            updated_by: actor.id,
          },
        },
        { upsert: true },
      );
    }

    for (const cell of cells) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'app_chrome.updated',
        entity_type: 'market_app_chrome',
        entity_id: `${dto.market}.${cell.slot}`,
        summary: chromeAuditSummary(
          dto.market,
          cell.slot,
          cell.destination,
          cell.badge,
        ),
        metadata: {
          market: dto.market,
          slot: cell.slot,
          from: previousValue(previous, cell.slot),
          to: cell.destination,
          badge: cell.badge,
        },
      });
    }

    return this.getView();
  }

  private async readRows(maxTimeMS?: number): Promise<StoredRow[]> {
    const query = this.entryModel.find();
    const bounded =
      maxTimeMS === undefined ? query : query.maxTimeMS(maxTimeMS);
    return (await bounded.lean().exec()) as StoredRow[];
  }
}

function publicChromeOf(
  rows: readonly StoredRow[],
  market: string | undefined,
): PublicAppChrome {
  const code = knownQueryMarket(market);
  const resolved = resolveAppChrome(rows, code);
  return { ...resolved, market: code };
}

function knownQueryMarket(market: string | undefined): string | null {
  if (typeof market !== 'string') return null;
  const code = market.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

type PatchedCell = {
  slot: AppChromeSlot;
  destination: string;
  badge: AppChromeFeatureBadge;
};

const FEATURE_SLOT_KEYS: ReadonlyArray<{
  key: AppChromeFeatureKey;
  slot: AppChromeSlot;
}> = [
  { key: 'golink', slot: 'feature.golink' },
  { key: 'quest', slot: 'feature.quest' },
  { key: 'gogopass', slot: 'feature.gogopass' },
  { key: 'gototrack', slot: 'feature.gototrack' },
  { key: 'referral', slot: 'feature.referral' },
  { key: 'credit_score', slot: 'feature.credit_score' },
  { key: 'missing_order', slot: 'feature.missing_order' },
  { key: 'spend', slot: 'feature.spend' },
  { key: 'compare', slot: 'feature.compare' },
  { key: 'onboarding', slot: 'feature.onboarding' },
  { key: 'chat', slot: 'feature.chat' },
  { key: 'support_chat', slot: 'feature.support_chat' },
];

function patchedCells(
  dto: UpdateAppChromeDto,
  previous: ResolvedAppChrome,
): PatchedCell[] {
  const cells: PatchedCell[] = [];
  if (dto.bottom_nav_4) {
    cells.push({
      slot: 'bottom_nav_4',
      destination: dto.bottom_nav_4,
      badge: 'none',
    });
  }

  const touched = new Set<AppChromeFeatureKey>();
  for (const { key } of FEATURE_SLOT_KEYS) {
    if (
      dto.features?.[key] !== undefined ||
      dto.feature_badges?.[key] !== undefined
    ) {
      touched.add(key);
    }
  }
  for (const { key, slot } of FEATURE_SLOT_KEYS) {
    if (!touched.has(key)) continue;
    const destination = dto.features?.[key] ?? previous.features[key];
    const badge = resolveFeatureBadge(
      destination,
      dto.feature_badges?.[key] ?? previous.feature_badges[key],
    );
    cells.push({ slot, destination, badge });
  }

  if (dto.mobile_density === 3 || dto.mobile_density === 5) {
    cells.push({
      slot: 'mobile.density',
      destination: String(dto.mobile_density),
      badge: 'none',
    });
  }
  return cells;
}

function previousValue(
  previous: ResolvedAppChrome,
  slot: AppChromeSlot,
): string {
  switch (slot) {
    case 'bottom_nav_4':
      return previous.bottom_nav_4;
    case 'feature.golink':
      return previous.features.golink;
    case 'feature.quest':
      return previous.features.quest;
    case 'feature.gogopass':
      return previous.features.gogopass;
    case 'feature.gototrack':
      return previous.features.gototrack;
    case 'feature.referral':
      return previous.features.referral;
    case 'feature.credit_score':
      return previous.features.credit_score;
    case 'feature.missing_order':
      return previous.features.missing_order;
    case 'feature.spend':
      return previous.features.spend;
    case 'feature.compare':
      return previous.features.compare;
    case 'feature.onboarding':
      return previous.features.onboarding;
    case 'feature.chat':
      return previous.features.chat;
    case 'feature.support_chat':
      return previous.features.support_chat;
    case 'mobile.density':
      return String(previous.mobile.density);
  }
}

function chromeAuditSummary(
  market: string,
  slot: AppChromeSlot,
  destination: string,
  badge: AppChromeFeatureBadge,
): string {
  const badgeSuffix = badge === 'beta' ? ' (Beta)' : '';
  switch (slot) {
    case 'bottom_nav_4':
      return `${market} 4th tab is now ${destination}`;
    case 'feature.golink':
      return `${market} GoGoLink is now ${destination}${badgeSuffix}`;
    case 'feature.quest':
      return `${market} GoGoQuest is now ${destination}${badgeSuffix}`;
    case 'feature.gogopass':
      return `${market} GoGoPass is now ${destination}${badgeSuffix}`;
    case 'feature.gototrack':
      return `${market} GoGoTrack is now ${destination}${badgeSuffix}`;
    case 'feature.referral':
      return `${market} referral reward is now ${destination}${badgeSuffix}`;
    case 'feature.credit_score':
      return `${market} credit score is now ${destination}${badgeSuffix}`;
    case 'feature.missing_order':
      return `${market} missing-order evidence is now ${destination}${badgeSuffix}`;
    case 'feature.spend':
      return `${market} GoGoSpend is now ${destination}${badgeSuffix}`;
    case 'feature.compare':
      return `${market} GoGoCompare is now ${destination}${badgeSuffix}`;
    case 'feature.onboarding':
      return `${market} first-launch onboarding is now ${destination}${badgeSuffix}`;
    case 'feature.chat':
      return `${market} in-app messages is now ${destination}${badgeSuffix}`;
    case 'feature.support_chat':
      return `${market} in-app support chat is now ${destination}${badgeSuffix}`;
    case 'mobile.density':
      return `${market} nav density is now ${destination}`;
  }
}
