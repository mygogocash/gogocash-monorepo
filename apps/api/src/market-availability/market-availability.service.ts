import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  HOME_MARKET,
  HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE,
  type MarketAvailability,
  type MarketAvailabilityRowLike,
  resolveMarketAvailability,
  resolveWithdrawFeeRule,
  WITHDRAW_MARKETS,
  type WithdrawFeeRateLike,
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
import {
  LegalDocument,
  type LegalDocumentDocument,
} from '../legal-documents/schemas/legal-document.schema';
import {
  FeeRate,
  type FeeRateDocument,
} from '../withdraw/schemas/feeRate.schema';
import { UpdateMarketAvailabilityDto } from './dto/update-market-availability.dto';
import {
  MarketAvailabilityEntry,
  type MarketAvailabilityEntryDocument,
} from './schemas/market-availability.schema';

/** A recorded row as the admin panel displays it — state plus provenance. */
export type MarketAvailabilityRecord = {
  market: string;
  launched?: boolean;
  withdrawals_enabled?: boolean;
  updated_at?: Date;
  updated_by?: string;
};

/**
 * Whether a market has the supporting configuration a launch needs.
 *
 * Advisory, never enforced: this reports, it does not block. The point is that
 * an operator releasing a brake can see whether the market can actually be paid
 * out before they do it — PH was opened with no fee rule at all, and nothing in
 * the product said so.
 */
export type MarketReadiness = {
  market: string;
  /**
   * `not-required` for the home market: `resolveWithdrawFeeRule` deliberately
   * never reads a region rule for it, so its fee comes from the global/scalar
   * lane and a region row would be dead config.
   */
  feeRule: 'ready' | 'missing' | 'not-required';
  /** Currency of the matched region rule, so the panel can show the lane. */
  feeRuleCurrency?: string;
  /**
   * Legal documents carrying a variant for THIS market. Informational, not a
   * blocker: a market with no variant falls back to the base document, which
   * every market shares. Zero means "using the base documents", not "missing".
   */
  legalVariants: number;
};

export type MarketAvailabilityView = {
  /** Resolved state of every known market — what the gate will enforce. */
  availability: MarketAvailability;
  /** The rows actually recorded, so the panel can show what is explicit. */
  recorded: MarketAvailabilityRecord[];
  /** Supporting-configuration coverage, per market. */
  readiness: MarketReadiness[];
};

type StoredRow = MarketAvailabilityRowLike & {
  updated_at?: unknown;
  updated_by?: unknown;
};

/**
 * The ledger currency every non-home market settles in.
 *
 * Every market except the home one is stablecoin-only (`MARKET_PAYOUT_RAILS` in
 * the withdraw contract), so USD is the fee lane their withdrawals resolve
 * against. Readiness has to ask about the same lane the resolver will use, or it
 * would report a rule that cannot apply.
 */
const NON_HOME_FEE_LANE_CURRENCY = 'USD';

@Injectable()
export class MarketAvailabilityService {
  constructor(
    @InjectModel(MarketAvailabilityEntry.name)
    private readonly entryModel: Model<MarketAvailabilityEntryDocument>,
    @InjectModel(FeeRate.name)
    private readonly feeRateModel: Model<FeeRateDocument>,
    @InjectModel(LegalDocument.name)
    private readonly legalDocumentModel: Model<LegalDocumentDocument>,
    private readonly activity: AdminActivityService,
  ) {}

  /**
   * The resolved state of every market.
   *
   * Deliberately does NOT catch. A Mongo failure here means the state is
   * unknown, and unknown is not the same as open — callers on the money path
   * must let the error propagate and refuse intake rather than fall back to a
   * permissive default. Swallowing it would turn a database blip into an
   * unbraked payout window.
   */
  async getAvailability(): Promise<MarketAvailability> {
    return resolveMarketAvailability(await this.readRows());
  }

  /** Resolved state, the recorded rows, and readiness — the admin panel's view. */
  async getView(): Promise<MarketAvailabilityView> {
    const [rows, readiness] = await Promise.all([
      this.readRows(),
      this.readReadiness(),
    ]);
    return {
      availability: resolveMarketAvailability(rows),
      recorded: rows.map((row) => ({
        market: String(row.market ?? ''),
        launched: typeof row.launched === 'boolean' ? row.launched : undefined,
        withdrawals_enabled:
          typeof row.withdrawals_enabled === 'boolean'
            ? row.withdrawals_enabled
            : undefined,
        updated_at: row.updated_at instanceof Date ? row.updated_at : undefined,
        updated_by:
          typeof row.updated_by === 'string' ? row.updated_by : undefined,
      })),
      readiness,
    };
  }

  /**
   * Record one market's state.
   *
   * Refuses rather than coerces, so an operator is told which rule stopped them
   * instead of being handed back a different state than the one they saved.
   */
  async applyPatch(
    dto: UpdateMarketAvailabilityDto,
    actor: AdminActor,
  ): Promise<MarketAvailabilityView> {
    const wantsLaunchChange = typeof dto.launched === 'boolean';
    const wantsBrakeChange = typeof dto.withdrawalsEnabled === 'boolean';

    if (!wantsLaunchChange && !wantsBrakeChange) {
      throw new BadRequestException(
        'Name at least one of launched or withdrawalsEnabled. An empty edit would record an audit row for a change that did not happen.',
      );
    }

    if (dto.market === HOME_MARKET && dto.launched === false) {
      throw new ConflictException(HOME_MARKET_ALWAYS_LAUNCHED_MESSAGE);
    }

    // Read BEFORE the write so the audit row can name what it changed from.
    const previous = resolveMarketAvailability(await this.readRows());

    await this.writeRow(dto, actor.id);

    // After the write, so an audit row never claims a change that failed to
    // persist. A dropped row is a gap in history; a fabricated one is worse.
    const events: {
      action: string;
      summary: string;
      from: boolean | null;
      to: boolean;
    }[] = [];
    if (wantsLaunchChange) {
      events.push({
        action: 'market_availability.launch_changed',
        summary: `${dto.market} is now ${dto.launched ? 'open' : 'closed'} to account placement`,
        from: previous[dto.market]?.launched ?? null,
        to: dto.launched as boolean,
      });
    }
    if (wantsBrakeChange) {
      events.push({
        action: 'market_availability.withdrawals_changed',
        summary: `${dto.market} withdrawal intake is now ${dto.withdrawalsEnabled ? 'running' : 'paused'}`,
        from: previous[dto.market]?.withdrawalsEnabled ?? null,
        to: dto.withdrawalsEnabled as boolean,
      });
    }
    for (const event of events) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: event.action,
        entity_type: 'market_availability',
        entity_id: dto.market,
        summary: event.summary,
        metadata: { market: dto.market, from: event.from, to: event.to },
      });
    }

    return this.getView();
  }

  /**
   * Upsert the one market named.
   *
   * `$set` only the flags the body actually named: a partial edit must not
   * silently reset the flag it did not mention.
   *
   * No transaction: this is a single-document upsert, which Mongo already
   * applies atomically, so a session would only add a commit round trip. The
   * sibling `auth_provider_availability` write does use one, but it is a
   * MULTI-document `bulkWrite` where a transaction genuinely earns its keep —
   * and note a transaction here would not buy write+audit atomicity either,
   * since the audit rows are appended after this returns.
   */
  private async writeRow(
    dto: UpdateMarketAvailabilityDto,
    actorId: string,
  ): Promise<void> {
    const update: Record<string, unknown> = {
      market: dto.market,
      updated_at: new Date(),
      updated_by: actorId,
    };
    if (typeof dto.launched === 'boolean') {
      update.launched = dto.launched;
    }
    if (typeof dto.withdrawalsEnabled === 'boolean') {
      update.withdrawals_enabled = dto.withdrawalsEnabled;
    }

    await this.entryModel.updateOne(
      { market: dto.market },
      { $set: update },
      { upsert: true },
    );
  }

  /**
   * Fee-rule and legal coverage per market.
   *
   * Asks `resolveWithdrawFeeRule` rather than re-deriving its match. The
   * resolver requires the region rule's currency to equal the market's fee lane,
   * and the Fee admin form defaults a new region row to THB — so a hand-rolled
   * check on `countryCode` alone would report a THB rule as Ready for a USD
   * market while the resolver silently ignored it and fell through to the global
   * lane. `source === 'region'` is the resolver's own statement that the rule
   * actually applied, which is the only thing worth reporting.
   */
  private async readReadiness(): Promise<MarketReadiness[]> {
    const [feeRate, marketDocs] = await Promise.all([
      this.feeRateModel.findOne().lean().exec(),
      this.legalDocumentModel
        .find({ market: { $ne: null } }, { market: 1 })
        .lean()
        .exec(),
    ]);

    const feeRateLike = (feeRate ?? {}) as WithdrawFeeRateLike;

    return WITHDRAW_MARKETS.map((market) => {
      const legalVariants = marketDocs.filter(
        (doc) => String(doc.market ?? '').toUpperCase() === market,
      ).length;

      if (market === HOME_MARKET) {
        return { market, feeRule: 'not-required' as const, legalVariants };
      }

      const resolved = resolveWithdrawFeeRule(
        feeRateLike,
        NON_HOME_FEE_LANE_CURRENCY,
        market,
      );
      const applied = resolved.source === 'region';

      return {
        market,
        feeRule: applied ? ('ready' as const) : ('missing' as const),
        feeRuleCurrency: applied ? resolved.currency : undefined,
        legalVariants,
      };
    });
  }

  private async readRows(): Promise<StoredRow[]> {
    return (await this.entryModel.find().lean().exec()) as StoredRow[];
  }
}
