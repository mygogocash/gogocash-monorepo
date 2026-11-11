import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, type PipelineStage } from 'mongoose';
import type {
  AdminV2MarketSummaryItem,
  AdminV2MarketsSummary,
  AdminV2SummaryResponse,
} from '@gogocash/contracts';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminCountrySet,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from '../admin/summary/admin-v2-summary';
import { mongoFilter } from '../common/mongo-query';
import { User, type UserDocument } from '../user/schemas/user.schema';
import { DEFAULT_MARKET } from '../utils/market';
import {
  Withdraw,
  type WithdrawDocument,
} from '../withdraw/schemas/withdraw.schema';
import { MarketAvailabilityService } from './market-availability.service';

/**
 * A sign-up counts when the account was made in the 7 x 24 h before `asOf`,
 * both edges included. Not the dashboard's `7d` preset, which counts whole
 * Bangkok days since #5540 (`dashboard-range.ts`).
 */
const SIGNUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

type MarketCountGroup = { _id?: unknown; count?: unknown };

/**
 * #4361 slice 7, owner question Q1 (option B, decided on 1 Nov 2026): the
 * countries an admin's counts cover. Head office gets every country, a
 * country or region admin only its own (a region is the union of its
 * countries), and an assignment that resolved to no country is refused
 * before any read. Option A (every admin sees every country) or option C
 * (head office only) changes this function alone.
 */
function marketsSummaryCountrySet(access: AdminGeoAccess): AdminCountrySet {
  if (isEmptyCountryAssignment(access.countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
  return access.countrySet;
}

/** One count per stored `market`, restricted to the admin's markets. */
function marketCountPipeline(
  filter: Record<string, any>,
  countrySet: AdminCountrySet,
): PipelineStage[] {
  return [
    { $match: mongoFilter(mergeMarketScope(filter, countrySet)) },
    { $group: { _id: '$market', count: mongoose.trusted({ $sum: 1 }) } },
  ];
}

/**
 * Counts per country code. A row with no market (missing or null, which
 * MongoDB groups together under null) is the home market, as
 * `marketScopeFilter` reads it. Nothing else is folded, so a lower-case,
 * padded or blank market counts under no listed country.
 */
function countsByMarket(groups: MarketCountGroup[]): Map<string, number> {
  const counted = new Map<string, number>();
  for (const group of groups) {
    const market = group._id == null ? DEFAULT_MARKET : group._id;
    if (typeof market !== 'string') continue;
    counted.set(
      market,
      (counted.get(market) ?? 0) + Math.trunc(Number(group.count) || 0),
    );
  }
  return counted;
}

@Injectable()
export class MarketsSummaryService {
  constructor(
    private readonly availability: MarketAvailabilityService,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<WithdrawDocument>,
  ) {}

  /**
   * #4361 (BE-02, page 71): `GET /admin/market-availability/summary`, the
   * counts for the Markets confirm pop-ups. One item per country the list's
   * `availability` holds, zeros included, cut to the admin's countries:
   * - `members`: accounts placed in the country (`users.market`) that are
   *   not switched off (`disabled` not true), the accounts that can sign in;
   * - `signups_7d`: accounts placed in the country and made in the 7 x 24 h
   *   before `now`, switched-off ones included;
   * - `withdrawals_in_review`: parent withdrawals (no `parent_withdraw_id`)
   *   with status `pending`, by the withdrawal's own market: the Withdraw
   *   page's To review tab.
   * Owner question Q2 (which accounts are members): option A, decided on
   * 1 Nov 2026. Three reads, each bounded at 5 s; a timeout fails the call
   * and never answers zeros.
   */
  async summary(
    access: AdminGeoAccess,
    now: Date,
  ): Promise<AdminV2SummaryResponse<AdminV2MarketsSummary>> {
    const countrySet = marketsSummaryCountrySet(access);
    const marketList = await this.availability.getAvailability();
    const listed = Object.keys(marketList).filter(
      (code) => isHqCountrySet(countrySet) || countrySet.includes(code),
    );
    const since = new Date(now.getTime() - SIGNUP_WINDOW_MS);
    const membersFilter = { disabled: mongoose.trusted({ $ne: true }) };
    const signupsFilter = {
      createdAt: mongoose.trusted({ $gte: since, $lte: now }),
    };
    const inReviewFilter = { status: 'pending', parent_withdraw_id: null };
    const [members, signups, inReview] = await Promise.all([
      this.userModel
        .aggregate<MarketCountGroup>(
          marketCountPipeline(membersFilter, countrySet),
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec(),
      this.userModel
        .aggregate<MarketCountGroup>(
          marketCountPipeline(signupsFilter, countrySet),
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec(),
      this.withdrawModel
        .aggregate<MarketCountGroup>(
          marketCountPipeline(inReviewFilter, countrySet),
          { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
        )
        .exec(),
    ]);
    const membersBy = countsByMarket(members);
    const signupsBy = countsByMarket(signups);
    const inReviewBy = countsByMarket(inReview);
    const items: Record<string, AdminV2MarketSummaryItem> = {};
    for (const code of listed) {
      items[code] = {
        counts: {
          members: membersBy.get(code) ?? 0,
          signups_7d: signupsBy.get(code) ?? 0,
          withdrawals_in_review: inReviewBy.get(code) ?? 0,
        },
      };
    }
    return adminV2SummaryBlock(
      { counts: noSummaryPart(), totals: noSummaryPart(), items },
      now,
    );
  }
}
