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
} from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { AdminActivityService } from '../admin/activity/admin-activity.service';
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

export type MarketAvailabilityView = {
  /** Resolved state of every known market — what the gate will enforce. */
  availability: MarketAvailability;
  /** The rows actually recorded, so the panel can show what is explicit. */
  recorded: MarketAvailabilityRecord[];
};

type StoredRow = MarketAvailabilityRowLike & {
  updated_at?: unknown;
  updated_by?: unknown;
};

@Injectable()
export class MarketAvailabilityService {
  constructor(
    @InjectModel(MarketAvailabilityEntry.name)
    private readonly entryModel: Model<MarketAvailabilityEntryDocument>,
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

  /** Resolved state plus the recorded rows, for the admin panel. */
  async getView(): Promise<MarketAvailabilityView> {
    const rows = await this.readRows();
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
    if (wantsLaunchChange) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'market_availability.launch_changed',
        entity_type: 'market_availability',
        entity_id: dto.market,
        summary: `${dto.market} is now ${dto.launched ? 'open' : 'closed'} to account placement`,
        metadata: {
          market: dto.market,
          from: previous[dto.market]?.launched ?? null,
          to: dto.launched,
        },
      });
    }
    if (wantsBrakeChange) {
      await this.activity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'market_availability.withdrawals_changed',
        entity_type: 'market_availability',
        entity_id: dto.market,
        summary: `${dto.market} withdrawal intake is now ${dto.withdrawalsEnabled ? 'running' : 'paused'}`,
        metadata: {
          market: dto.market,
          from: previous[dto.market]?.withdrawalsEnabled ?? null,
          to: dto.withdrawalsEnabled,
        },
      });
    }

    return this.getView();
  }

  /**
   * Upsert the one market named, inside a transaction.
   *
   * `$set` only the flags the body actually named: a partial edit must not
   * silently reset the flag it did not mention. The transaction matches the
   * other privileged writes in this deployment (admin point grants, admin
   * invites) and means a failed upsert cannot leave the row half-written.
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

    const session = await this.entryModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        await this.entryModel.updateOne(
          { market: dto.market },
          { $set: update },
          { upsert: true, session },
        );
      });
    } finally {
      await session.endSession();
    }
  }

  private async readRows(): Promise<StoredRow[]> {
    return (await this.entryModel.find().lean().exec()) as StoredRow[];
  }
}
