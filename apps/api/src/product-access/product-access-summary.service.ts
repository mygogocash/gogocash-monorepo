import { ForbiddenException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, type PipelineStage } from 'mongoose';
import type {
  AdminV2ProductAccessSummary,
  AdminV2SummaryResponse,
  AppChromeMatrix,
} from '@gogocash/contracts';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../admin/scope/admin-geo-scope';
import {
  ADMIN_V2_SUMMARY_MAX_TIME_MS,
  adminV2SummaryBlock,
  noSummaryPart,
} from '../admin/summary/admin-v2-summary';
import { AppChromeService } from '../app-chrome/app-chrome.service';
import { mongoFilter } from '../common/mongo-query';
import { User } from '../user/schemas/user.schema';
import { DEFAULT_MARKET } from '../utils/market';

type MarketCountGroup = { _id?: unknown; count?: unknown };

/**
 * #4361 slice 7, owner question Q1 (option B, decided on 1 Nov 2026): who
 * may read the reach. Each product's figure covers every country where it is
 * on, so it goes only to an admin who sees all of those countries: head
 * office always, and a country or region admin (a region is the union of its
 * countries) only when its countries include every country where either
 * product is on. An assignment that resolved to no country is refused at
 * once, before any read. The check this returns runs on the live countries
 * before any member is counted. One refusal covers both products, so a
 * partial figure is never sent. Option A (every admin) or option C (head
 * office only) changes this function alone.
 */
function productReachGate(
  access: AdminGeoAccess,
): (live: readonly string[]) => void {
  if (isEmptyCountryAssignment(access.countrySet)) {
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  }
  const seen = access.countrySet;
  return (live) => {
    if (isHqCountrySet(seen)) return;
    if (live.every((code) => seen.includes(code))) return;
    throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  };
}

/**
 * The countries where a product is on: its app menu switch resolves to
 * `live`, by the rule the admin panel and the app use. `getView()` resolves
 * every registered country and every country a switch is recorded for; a
 * country with no switch recorded has the product off.
 */
function countriesWhereOn(
  chrome: AppChromeMatrix,
  product: 'spend' | 'compare',
): string[] {
  return Object.keys(chrome).filter(
    (code) => chrome[code].features[product] === 'live',
  );
}

/**
 * The members in the given countries, one count per stored `market`: the
 * accounts that are not switched off (`disabled` not true), so can still
 * sign in. The same member rule as the Markets counts (#4361, page 71); one
 * shared helper is a follow-up once both are merged.
 */
function memberCountPipeline(countries: readonly string[]): PipelineStage[] {
  return [
    {
      $match: mongoFilter(
        mergeMarketScope(
          { disabled: mongoose.trusted({ $ne: true }) },
          countries,
        ),
      ),
    },
    { $group: { _id: '$market', count: mongoose.trusted({ $sum: 1 }) } },
  ];
}

/**
 * Counts per country code. A member with no market (missing or null, which
 * MongoDB groups together under null) is in the home market, as
 * `marketScopeFilter` reads it. Nothing else is folded, so a lower-case,
 * padded or blank market counts under no country.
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
export class ProductAccessSummaryService {
  constructor(
    private readonly appChrome: AppChromeService,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  /**
   * #4361 (BE-02, page 29): `GET /admin/product-access/summary`, the reach
   * the Product access confirm shows before "Everyone" is picked. Per
   * product, `everyone_reach` is the members placed (`users.market`) in the
   * countries where that product is on, whatever the product's mode is now.
   * GoGoCompare's "Everyone" also lets in visitors who are not signed in;
   * they cannot be counted and are not. Owner question Q2 (which accounts
   * are members): option A, decided on 1 Nov 2026. Two reads: the
   * switches, as the admin panel reads them, then at most one member count
   * bounded at 5 s; a timeout fails the call and never answers zeros.
   */
  async summary(
    access: AdminGeoAccess,
    now: Date,
  ): Promise<AdminV2SummaryResponse<AdminV2ProductAccessSummary>> {
    const assertSeesLive = productReachGate(access);
    const { chrome } = await this.appChrome.getView();
    const spendOn = countriesWhereOn(chrome, 'spend');
    const compareOn = countriesWhereOn(chrome, 'compare');
    const live = Object.keys(chrome).filter(
      (code) => spendOn.includes(code) || compareOn.includes(code),
    );
    assertSeesLive(live);
    const groups =
      live.length === 0
        ? []
        : await this.userModel
            .aggregate<MarketCountGroup>(memberCountPipeline(live), {
              maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS,
            })
            .exec();
    const members = countsByMarket(groups);
    const reach = (countries: readonly string[]) =>
      countries.reduce((sum, code) => sum + (members.get(code) ?? 0), 0);
    return adminV2SummaryBlock(
      {
        counts: noSummaryPart(),
        totals: noSummaryPart(),
        items: {
          spend: { counts: { everyone_reach: reach(spendOn) } },
          compare: { counts: { everyone_reach: reach(compareOn) } },
        },
      },
      now,
    );
  }
}
