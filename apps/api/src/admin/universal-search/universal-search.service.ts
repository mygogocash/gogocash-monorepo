import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  mongoEq,
  mongoFilter,
  mongoNumberOrTextIn,
  requireTrimmedString,
} from 'src/common/mongo-query';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;
const MAX_EXPAND = 20;

export type UniversalSearchMatchKind =
  | 'member'
  | 'conversion_id'
  | 'partner_record'
  | 'order_number'
  | 'order_key'
  | 'claim'
  | 'tap';

export type UniversalSearchMemberHit = {
  _id: string;
  email?: string;
  username?: string;
  mobile?: string;
  market?: string;
};

export type UniversalSearchConversionHit = {
  conversion_id: number | string;
  provider_conversion_id?: string;
  order_key?: string;
  offer_name?: string;
  conversion_status?: string;
  adv_sub1?: string;
  adv_sub2?: string;
  adv_sub3?: string;
  adv_sub4?: string;
  user_id?: string;
  source?: string;
  datetime_conversion?: Date | string;
};

export type UniversalSearchClaimHit = {
  _id: string;
  order_id?: string;
  status?: string;
  user_id?: string;
  offer_name?: string;
  purchase_date?: Date | string;
};

export type UniversalSearchTapHit = {
  _id: string;
  tap_id?: string;
  user_id?: string;
  offer_id?: number;
  partner?: string;
  flow?: string;
  result?: string;
  occurred_at?: Date | string;
};

export type UniversalSearchWithdrawHit = {
  _id: string;
  user_id?: string;
  status?: string;
  amount_net?: number;
  currency?: string;
  conversion_id?: number[];
};

export type UniversalSearchChain = {
  member: UniversalSearchMemberHit | null;
  conversions: UniversalSearchConversionHit[];
  claims: UniversalSearchClaimHit[];
  taps: UniversalSearchTapHit[];
  withdraws: UniversalSearchWithdrawHit[];
  matched_by: UniversalSearchMatchKind[];
};

export type UniversalSearchResult = {
  query: string;
  chains: UniversalSearchChain[];
  members: UniversalSearchMemberHit[];
  conversions: UniversalSearchConversionHit[];
  claims: UniversalSearchClaimHit[];
  taps: UniversalSearchTapHit[];
  withdraws: UniversalSearchWithdrawHit[];
};

/**
 * #3132 / #3127 H1 — one admin search across members, partner records
 * (conversions), order numbers, claims and taps, returning linked chains.
 *
 * Uses today's fields (`conversion_id`, `provider_conversion_id`, `adv_sub*`,
 * claim `order_id`) and also matches `order_key` / `tap_id` when #3108 / #3109
 * have written them. Read-only.
 */
@Injectable()
export class UniversalSearchService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
  ) {}

  async search(
    rawQuery: string | undefined,
    options: { limit?: number } = {},
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<UniversalSearchResult> {
    const query = requireTrimmedString(rawQuery, 200, 'search');
    const limit = clampLimit(options.limit);
    if (isEmptyCountryAssignment(access.countrySet)) {
      return emptyResult(query);
    }

    const [members, conversions, claims, taps] = await Promise.all([
      this.findMembers(query, limit, access),
      this.findConversions(query, limit, access),
      this.findClaims(query, limit, access),
      this.findTaps(query, limit, access),
    ]);

    const userIds = new Set<string>();
    for (const m of members) userIds.add(m._id);
    for (const c of conversions) if (c.user_id) userIds.add(c.user_id);
    for (const claim of claims) if (claim.user_id) userIds.add(claim.user_id);
    for (const tap of taps) if (tap.user_id) userIds.add(tap.user_id);

    const orderTokens = new Set<string>();
    orderTokens.add(query);
    for (const c of conversions) {
      for (const token of [
        c.adv_sub1,
        c.adv_sub2,
        c.adv_sub3,
        c.adv_sub4,
        c.order_key,
        c.provider_conversion_id,
      ]) {
        if (token?.trim()) orderTokens.add(token.trim());
      }
    }
    for (const claim of claims) {
      if (claim.order_id?.trim()) orderTokens.add(claim.order_id.trim());
    }

    const [
      linkedMembers,
      linkedConversions,
      linkedClaims,
      linkedTaps,
      withdraws,
    ] = await Promise.all([
      this.membersByIds([...userIds], access),
      this.conversionsForLinks([...userIds], [...orderTokens], limit, access),
      this.claimsForLinks([...userIds], [...orderTokens], limit, access),
      this.tapsForUsers([...userIds], limit),
      this.withdrawsForUsersAndConversions(
        [...userIds],
        conversions.map((c) => c.conversion_id),
        limit,
      ),
    ]);

    const memberById = new Map<string, UniversalSearchMemberHit>();
    for (const m of [...members, ...linkedMembers]) memberById.set(m._id, m);

    const conversionById = new Map<string, UniversalSearchConversionHit>();
    for (const c of [...conversions, ...linkedConversions]) {
      conversionById.set(String(c.conversion_id), c);
      if (c.user_id) userIds.add(c.user_id);
    }
    const claimById = new Map<string, UniversalSearchClaimHit>();
    for (const c of [...claims, ...linkedClaims]) {
      claimById.set(c._id, c);
      if (c.user_id) userIds.add(c.user_id);
    }
    const tapById = new Map<string, UniversalSearchTapHit>();
    for (const t of [...taps, ...linkedTaps]) {
      tapById.set(t._id, t);
      if (t.user_id) userIds.add(t.user_id);
    }
    const withdrawById = new Map<string, UniversalSearchWithdrawHit>();
    for (const w of withdraws) withdrawById.set(w._id, w);

    // Pull any members discovered only via linked rows.
    const missingMemberIds = [...userIds].filter((id) => !memberById.has(id));
    if (missingMemberIds.length) {
      for (const m of await this.membersByIds(missingMemberIds, access)) {
        memberById.set(m._id, m);
      }
    }

    const seedKinds = detectMatchKinds(query, {
      members,
      conversions,
      claims,
      taps,
    });

    const chains = buildChains({
      query,
      seedKinds,
      members: [...memberById.values()],
      conversions: [...conversionById.values()],
      claims: [...claimById.values()],
      taps: [...tapById.values()],
      withdraws: [...withdrawById.values()],
      seedMemberIds: new Set(members.map((m) => m._id)),
      seedConversionIds: new Set(
        conversions.map((c) => String(c.conversion_id)),
      ),
      seedClaimIds: new Set(claims.map((c) => c._id)),
      seedTapIds: new Set(taps.map((t) => t._id)),
    });

    return {
      query,
      chains,
      members: [...memberById.values()].slice(0, limit),
      conversions: [...conversionById.values()].slice(0, limit),
      claims: [...claimById.values()].slice(0, limit),
      taps: [...tapById.values()].slice(0, limit),
      withdraws: [...withdrawById.values()].slice(0, limit),
    };
  }

  private async findMembers(
    query: string,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<UniversalSearchMemberHit[]> {
    const escaped = escapeRegexLiteral(query);
    const or: Record<string, unknown>[] = [
      { username: { $regex: escaped, $options: 'i' } },
      { email: { $regex: escaped, $options: 'i' } },
      { mobile: { $regex: escaped, $options: 'i' } },
    ];
    if (OBJECT_ID_HEX.test(query)) {
      or.push({ _id: new Types.ObjectId(query) });
    }
    const filter = mergeMarketScope(
      mongoFilter({ $or: or }),
      access.countrySet,
    );
    const rows = await this.userModel
      .find(filter)
      .select({ _id: 1, username: 1, email: 1, mobile: 1, market: 1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map(toMemberHit);
  }

  private async findConversions(
    query: string,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<UniversalSearchConversionHit[]> {
    const or: Record<string, unknown>[] = [
      { conversion_id: mongoNumberOrTextIn(query) },
      { provider_conversion_id: mongoEq(query) },
      { order_key: mongoEq(query) },
      { adv_sub1: mongoEq(query) },
      { adv_sub2: mongoEq(query) },
      { adv_sub3: mongoEq(query) },
      { adv_sub4: mongoEq(query) },
    ];
    if (OBJECT_ID_HEX.test(query)) {
      or.push({ user_id: new Types.ObjectId(query) });
      or.push({
        aff_sub1: { $regex: escapeRegexLiteral(query), $options: 'i' },
      });
    }
    const filter = mergeMarketScope(
      mongoFilter({ $or: or }),
      access.countrySet,
    );
    const rows = await this.conversionModel
      .find(filter)
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map(toConversionHit);
  }

  private async findClaims(
    query: string,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<UniversalSearchClaimHit[]> {
    const or: Record<string, unknown>[] = [
      { order_id: mongoEq(query) },
      { orderId: mongoEq(query) },
    ];
    if (OBJECT_ID_HEX.test(query)) {
      or.push({ _id: new Types.ObjectId(query) });
      or.push({ user_id: new Types.ObjectId(query) });
    }
    // Claims store user_id; scope by looking up in-scope users when not HQ.
    let filter: Record<string, unknown> = { $or: or };
    if (access.countrySet !== 'all') {
      const scopedUsers = await this.userModel
        .find(mergeMarketScope({}, access.countrySet))
        .select({ _id: 1 })
        .limit(5000)
        .lean()
        .exec();
      const ids = scopedUsers.map((u) => u._id);
      filter = { $and: [{ $or: or }, { user_id: { $in: ids } }] };
    }
    const rows = await this.claimModel
      .find(mongoFilter(filter))
      .select({
        _id: 1,
        order_id: 1,
        orderId: 1,
        status: 1,
        user_id: 1,
        purchase_date: 1,
        offer_snapshot: 1,
      })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map(toClaimHit);
  }

  private async findTaps(
    query: string,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<UniversalSearchTapHit[]> {
    const or: Record<string, unknown>[] = [{ tap_id: mongoEq(query) }];
    if (OBJECT_ID_HEX.test(query)) {
      or.push({ _id: new Types.ObjectId(query) });
      or.push({ user_id: new Types.ObjectId(query) });
    }
    let filter: Record<string, unknown> = { $or: or };
    if (access.countrySet !== 'all') {
      const scopedUsers = await this.userModel
        .find(mergeMarketScope({}, access.countrySet))
        .select({ _id: 1 })
        .limit(5000)
        .lean()
        .exec();
      filter = {
        $and: [
          { $or: or },
          { user_id: { $in: scopedUsers.map((u) => u._id) } },
        ],
      };
    }
    const rows = await this.tapModel
      .find(mongoFilter(filter))
      .select({
        _id: 1,
        tap_id: 1,
        user_id: 1,
        offer_id: 1,
        partner: 1,
        flow: 1,
        result: 1,
        occurred_at: 1,
      })
      .sort({ occurred_at: -1 })
      .limit(limit)
      .lean()
      .exec();
    return rows.map(toTapHit);
  }

  private async membersByIds(
    ids: string[],
    access: AdminGeoAccess,
  ): Promise<UniversalSearchMemberHit[]> {
    const objectIds = ids
      .filter((id) => OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (!objectIds.length) return [];
    const filter = mergeMarketScope(
      mongoFilter({ _id: { $in: objectIds } }),
      access.countrySet,
    );
    const rows = await this.userModel
      .find(filter)
      .select({ _id: 1, username: 1, email: 1, mobile: 1, market: 1 })
      .lean()
      .exec();
    return rows.map(toMemberHit);
  }

  private async conversionsForLinks(
    userIds: string[],
    orderTokens: string[],
    limit: number,
    access: AdminGeoAccess,
  ): Promise<UniversalSearchConversionHit[]> {
    const or: Record<string, unknown>[] = [];
    const objectIds = userIds
      .filter((id) => OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (objectIds.length) or.push({ user_id: { $in: objectIds } });
    for (const token of orderTokens.slice(0, MAX_EXPAND)) {
      or.push({ adv_sub1: mongoEq(token) });
      or.push({ adv_sub2: mongoEq(token) });
      or.push({ order_key: mongoEq(token) });
      or.push({ provider_conversion_id: mongoEq(token) });
    }
    if (!or.length) return [];
    const filter = mergeMarketScope(
      mongoFilter({ $or: or }),
      access.countrySet,
    );
    const rows = await this.conversionModel
      .find(filter)
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(Math.min(MAX_EXPAND, limit * 2))
      .lean()
      .exec();
    return rows.map(toConversionHit);
  }

  private async claimsForLinks(
    userIds: string[],
    orderTokens: string[],
    limit: number,
    access: AdminGeoAccess,
  ): Promise<UniversalSearchClaimHit[]> {
    const or: Record<string, unknown>[] = [];
    const objectIds = userIds
      .filter((id) => OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (objectIds.length) or.push({ user_id: { $in: objectIds } });
    for (const token of orderTokens.slice(0, MAX_EXPAND)) {
      or.push({ order_id: mongoEq(token) });
      or.push({ orderId: mongoEq(token) });
    }
    if (!or.length) return [];
    let filter: Record<string, unknown> = { $or: or };
    if (access.countrySet !== 'all') {
      const scoped = await this.userModel
        .find(mergeMarketScope({}, access.countrySet))
        .select({ _id: 1 })
        .limit(5000)
        .lean()
        .exec();
      filter = {
        $and: [{ $or: or }, { user_id: { $in: scoped.map((u) => u._id) } }],
      };
    }
    const rows = await this.claimModel
      .find(mongoFilter(filter))
      .select({
        _id: 1,
        order_id: 1,
        orderId: 1,
        status: 1,
        user_id: 1,
        purchase_date: 1,
        offer_snapshot: 1,
      })
      .sort({ createdAt: -1 })
      .limit(Math.min(MAX_EXPAND, limit * 2))
      .lean()
      .exec();
    return rows.map(toClaimHit);
  }

  private async tapsForUsers(
    userIds: string[],
    limit: number,
  ): Promise<UniversalSearchTapHit[]> {
    const objectIds = userIds
      .filter((id) => OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (!objectIds.length) return [];
    const rows = await this.tapModel
      .find(mongoFilter({ user_id: { $in: objectIds } }))
      .select({
        _id: 1,
        tap_id: 1,
        user_id: 1,
        offer_id: 1,
        partner: 1,
        flow: 1,
        result: 1,
        occurred_at: 1,
      })
      .sort({ occurred_at: -1 })
      .limit(Math.min(MAX_EXPAND, limit * 2))
      .lean()
      .exec();
    return rows.map(toTapHit);
  }

  private async withdrawsForUsersAndConversions(
    userIds: string[],
    conversionIds: Array<number | string>,
    limit: number,
  ): Promise<UniversalSearchWithdrawHit[]> {
    const or: Record<string, unknown>[] = [];
    const objectIds = userIds
      .filter((id) => OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (objectIds.length) or.push({ user_id: { $in: objectIds } });
    const numericIds = conversionIds
      .map((id) => Number(id))
      .filter((n) => Number.isSafeInteger(n));
    if (numericIds.length) or.push({ conversion_id: { $in: numericIds } });
    if (!or.length) return [];
    const rows = await this.withdrawModel
      .find(mongoFilter({ $or: or }))
      .select({
        _id: 1,
        user_id: 1,
        status: 1,
        amount_net: 1,
        currency: 1,
        conversion_id: 1,
      })
      .sort({ createdAt: -1 })
      .limit(Math.min(MAX_EXPAND, limit * 2))
      .lean()
      .exec();
    return rows.map(toWithdrawHit);
  }
}

const CONVERSION_PROJECTION = {
  conversion_id: 1,
  provider_conversion_id: 1,
  order_key: 1,
  offer_name: 1,
  conversion_status: 1,
  adv_sub1: 1,
  adv_sub2: 1,
  adv_sub3: 1,
  adv_sub4: 1,
  user_id: 1,
  source: 1,
  datetime_conversion: 1,
} as const;

function clampLimit(value: number | undefined): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(n)));
}

function emptyResult(query: string): UniversalSearchResult {
  return {
    query,
    chains: [],
    members: [],
    conversions: [],
    claims: [],
    taps: [],
    withdraws: [],
  };
}

function stringifyId(value: unknown): string | undefined {
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) return value;
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value && typeof value === 'object' && 'toHexString' in value) {
    const fn = (value as { toHexString?: () => string }).toHexString;
    if (typeof fn === 'function') return fn.call(value);
  }
  return undefined;
}

function asRecord(row: unknown): Record<string, unknown> {
  return row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
}

function toMemberHit(row: unknown): UniversalSearchMemberHit {
  const data = asRecord(row);
  return {
    _id: stringifyId(data._id) ?? String(data._id ?? ''),
    email: typeof data.email === 'string' ? data.email : undefined,
    username: typeof data.username === 'string' ? data.username : undefined,
    mobile: typeof data.mobile === 'string' ? data.mobile : undefined,
    market: typeof data.market === 'string' ? data.market : undefined,
  };
}

function toConversionHit(row: unknown): UniversalSearchConversionHit {
  const data = asRecord(row);
  return {
    conversion_id: data.conversion_id as number | string,
    provider_conversion_id:
      typeof data.provider_conversion_id === 'string'
        ? data.provider_conversion_id
        : undefined,
    order_key: typeof data.order_key === 'string' ? data.order_key : undefined,
    offer_name:
      typeof data.offer_name === 'string' ? data.offer_name : undefined,
    conversion_status:
      typeof data.conversion_status === 'string'
        ? data.conversion_status
        : undefined,
    adv_sub1: typeof data.adv_sub1 === 'string' ? data.adv_sub1 : undefined,
    adv_sub2: typeof data.adv_sub2 === 'string' ? data.adv_sub2 : undefined,
    adv_sub3: typeof data.adv_sub3 === 'string' ? data.adv_sub3 : undefined,
    adv_sub4: typeof data.adv_sub4 === 'string' ? data.adv_sub4 : undefined,
    user_id: stringifyId(data.user_id),
    source: typeof data.source === 'string' ? data.source : undefined,
    datetime_conversion: data.datetime_conversion as Date | string | undefined,
  };
}

function toClaimHit(row: unknown): UniversalSearchClaimHit {
  const data = asRecord(row);
  const orderId =
    (typeof data.order_id === 'string' && data.order_id) ||
    (typeof data.orderId === 'string' && data.orderId) ||
    undefined;
  const offerSnapshot = data.offer_snapshot as { name?: string } | undefined;
  return {
    _id: stringifyId(data._id) ?? String(data._id ?? ''),
    order_id: orderId,
    status: typeof data.status === 'string' ? data.status : undefined,
    user_id: stringifyId(data.user_id),
    offer_name:
      typeof offerSnapshot?.name === 'string' ? offerSnapshot.name : undefined,
    purchase_date: data.purchase_date as Date | string | undefined,
  };
}

function toTapHit(row: unknown): UniversalSearchTapHit {
  const data = asRecord(row);
  return {
    _id: stringifyId(data._id) ?? String(data._id ?? ''),
    tap_id: typeof data.tap_id === 'string' ? data.tap_id : undefined,
    user_id: stringifyId(data.user_id),
    offer_id: typeof data.offer_id === 'number' ? data.offer_id : undefined,
    partner: typeof data.partner === 'string' ? data.partner : undefined,
    flow: typeof data.flow === 'string' ? data.flow : undefined,
    result: typeof data.result === 'string' ? data.result : undefined,
    occurred_at: data.occurred_at as Date | string | undefined,
  };
}

function toWithdrawHit(row: unknown): UniversalSearchWithdrawHit {
  const data = asRecord(row);
  return {
    _id: stringifyId(data._id) ?? String(data._id ?? ''),
    user_id: stringifyId(data.user_id),
    status: typeof data.status === 'string' ? data.status : undefined,
    amount_net:
      typeof data.amount_net === 'number' ? data.amount_net : undefined,
    currency: typeof data.currency === 'string' ? data.currency : undefined,
    conversion_id: Array.isArray(data.conversion_id)
      ? (data.conversion_id as number[])
      : undefined,
  };
}

function detectMatchKinds(
  query: string,
  seed: {
    members: UniversalSearchMemberHit[];
    conversions: UniversalSearchConversionHit[];
    claims: UniversalSearchClaimHit[];
    taps: UniversalSearchTapHit[];
  },
): Set<UniversalSearchMatchKind> {
  const kinds = new Set<UniversalSearchMatchKind>();
  if (seed.members.length) kinds.add('member');
  if (seed.claims.length) kinds.add('claim');
  if (seed.taps.length) kinds.add('tap');
  for (const c of seed.conversions) {
    if (String(c.conversion_id) === query) kinds.add('conversion_id');
    if (c.provider_conversion_id === query) kinds.add('partner_record');
    if (c.order_key === query) kinds.add('order_key');
    if (
      c.adv_sub1 === query ||
      c.adv_sub2 === query ||
      c.adv_sub3 === query ||
      c.adv_sub4 === query
    ) {
      kinds.add('order_number');
    }
  }
  if (seed.conversions.length && kinds.size === (seed.members.length ? 1 : 0)) {
    // Conversion hit that didn't classify above (e.g. aff_sub1 / user_id).
    if (!kinds.has('conversion_id') && !kinds.has('partner_record')) {
      kinds.add('conversion_id');
    }
  }
  return kinds;
}

function buildChains(input: {
  query: string;
  seedKinds: Set<UniversalSearchMatchKind>;
  members: UniversalSearchMemberHit[];
  conversions: UniversalSearchConversionHit[];
  claims: UniversalSearchClaimHit[];
  taps: UniversalSearchTapHit[];
  withdraws: UniversalSearchWithdrawHit[];
  seedMemberIds: Set<string>;
  seedConversionIds: Set<string>;
  seedClaimIds: Set<string>;
  seedTapIds: Set<string>;
}): UniversalSearchChain[] {
  const byUser = new Map<string, UniversalSearchChain>();
  const orphans: UniversalSearchChain[] = [];

  const ensureUser = (userId: string): UniversalSearchChain => {
    let chain = byUser.get(userId);
    if (!chain) {
      chain = {
        member: null,
        conversions: [],
        claims: [],
        taps: [],
        withdraws: [],
        matched_by: [],
      };
      byUser.set(userId, chain);
    }
    return chain;
  };

  for (const m of input.members) {
    const chain = ensureUser(m._id);
    chain.member = m;
    if (input.seedMemberIds.has(m._id)) {
      addKind(chain, 'member');
    }
  }

  for (const c of input.conversions) {
    if (c.user_id) {
      const chain = ensureUser(c.user_id);
      pushUnique(chain.conversions, c, (x) => String(x.conversion_id));
      if (input.seedConversionIds.has(String(c.conversion_id))) {
        for (const kind of input.seedKinds) {
          if (kind !== 'member' && kind !== 'claim' && kind !== 'tap') {
            addKind(chain, kind);
          }
        }
        if (input.seedKinds.size === 0) addKind(chain, 'conversion_id');
      }
    } else {
      orphans.push({
        member: null,
        conversions: [c],
        claims: [],
        taps: [],
        withdraws: [],
        matched_by: [...input.seedKinds].filter(
          (k) => k !== 'member' && k !== 'claim' && k !== 'tap',
        ),
      });
    }
  }

  for (const claim of input.claims) {
    if (claim.user_id) {
      const chain = ensureUser(claim.user_id);
      pushUnique(chain.claims, claim, (x) => x._id);
      if (input.seedClaimIds.has(claim._id)) addKind(chain, 'claim');
    } else {
      orphans.push({
        member: null,
        conversions: [],
        claims: [claim],
        taps: [],
        withdraws: [],
        matched_by: ['claim'],
      });
    }
  }

  for (const tap of input.taps) {
    if (tap.user_id) {
      const chain = ensureUser(tap.user_id);
      pushUnique(chain.taps, tap, (x) => x._id);
      if (input.seedTapIds.has(tap._id)) addKind(chain, 'tap');
    }
  }

  for (const w of input.withdraws) {
    if (w.user_id && byUser.has(w.user_id)) {
      pushUnique(byUser.get(w.user_id)!.withdraws, w, (x) => x._id);
    }
  }

  const chains = [...byUser.values(), ...orphans].filter(
    (c) =>
      c.member ||
      c.conversions.length ||
      c.claims.length ||
      c.taps.length ||
      c.withdraws.length,
  );
  // Prefer chains that matched the query seed.
  chains.sort((a, b) => b.matched_by.length - a.matched_by.length);
  return chains;
}

function addKind(
  chain: UniversalSearchChain,
  kind: UniversalSearchMatchKind,
): void {
  if (!chain.matched_by.includes(kind)) chain.matched_by.push(kind);
}

function pushUnique<T>(list: T[], item: T, keyOf: (item: T) => string): void {
  const key = keyOf(item);
  if (list.some((existing) => keyOf(existing) === key)) return;
  list.push(item);
}
