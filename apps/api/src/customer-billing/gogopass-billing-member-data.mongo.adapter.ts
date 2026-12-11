import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { User } from 'src/user/schemas/user.schema';
import { gogopassBillingMemberReadFilter } from './gogopass-billing-ledger.contract';
import {
  GoGoPassBillingMemberDataPort,
  type GoGoPassBillingActivityFilter,
  type GoGoPassBillingMemberAccount,
  type GoGoPassBillingMemberLedgerRow,
  type GoGoPassBillingMemberRowsKey,
} from './gogopass-billing-member-data.port';
import { GoGoPassBillingEvent } from './schemas/gogopass-billing-ledger.schema';

/**
 * The only ledger fields a member read loads. Never the RevenueCat event id,
 * the store transaction ids, the raw provider event type, the member link or
 * the RevenueCat app user id.
 */
const MEMBER_READ_FIELDS =
  '_id event_type observed_at product_id new_product_id period_type store environment price_minor currency reason is_family_share purchased_at expires_at';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** The member read rules, with the member's id as the ObjectId it is stored as. */
function memberReadFilter(key: GoGoPassBillingMemberRowsKey) {
  return gogopassBillingMemberReadFilter(
    new Types.ObjectId(key.userId),
    key.revenueCatAppUserId,
  );
}

/** #4069 S1d: bounded activity filter layered over `memberReadFilter`. */
function memberActivityFilter(
  key: GoGoPassBillingMemberRowsKey,
  filter: GoGoPassBillingActivityFilter,
): Record<string, unknown> | null {
  if (!filter.eventTypes.length) return null;
  const clauses: Record<string, unknown>[] = [
    memberReadFilter(key),
    { event_type: { $in: [...filter.eventTypes] } },
    {
      observed_at: {
        $type: 'date',
        ...(filter.start ? { $gte: filter.start } : {}),
        ...(filter.endExclusive ? { $lt: filter.endExclusive } : {}),
      },
    },
  ];
  const search = filter.search?.trim() ?? '';
  if (search) {
    const titleMatched = new Set(filter.titleMatchedEventTypes ?? []);
    const allMatchedByTitle = filter.eventTypes.every((type) =>
      type === 'initial'
        ? titleMatched.has('initial') && filter.matchTrialStart === true
        : titleMatched.has(type),
    );
    if (!allMatchedByTitle) {
      const pattern = escapeRegexLiteral(search);
      const underscorePattern = escapeRegexLiteral(search.replace(/\s+/g, '_'));
      const hiddenStoreTokens = [
        'unknown',
        ...(filter.mappedStoreTokens ?? []),
      ];
      const unmappedStoreOr: Record<string, unknown>[] = [
        { store: { $regex: pattern, $options: 'i' } },
        ...(underscorePattern !== pattern
          ? [{ store: { $regex: underscorePattern, $options: 'i' } }]
          : []),
      ];
      const anyOf: Record<string, unknown>[] = [
        { product_id: { $regex: pattern, $options: 'i' } },
        { new_product_id: { $regex: pattern, $options: 'i' } },
        {
          $and: [
            { store: { $nin: hiddenStoreTokens } },
            unmappedStoreOr.length === 1
              ? unmappedStoreOr[0]
              : { $or: unmappedStoreOr },
          ],
        },
        { reason: { $regex: pattern, $options: 'i' } },
        ...(underscorePattern !== pattern
          ? [{ reason: { $regex: underscorePattern, $options: 'i' } }]
          : []),
      ];
      if (filter.periodTokensMatchingSearch?.length) {
        anyOf.push({
          period_type: { $in: [...filter.periodTokensMatchingSearch] },
        });
      }
      if ('sandbox'.includes(search.toLowerCase())) {
        anyOf.push({ environment: 'sandbox' });
      }
      if (OBJECT_ID_HEX.test(search)) {
        anyOf.push({ _id: new Types.ObjectId(search) });
      }
      if (filter.storeTokensMatchingSearch?.length) {
        anyOf.push({ store: { $in: [...filter.storeTokensMatchingSearch] } });
      }
      const nonInitialTitleMatched = [...titleMatched].filter(
        (type) => type !== 'initial',
      );
      if (nonInitialTitleMatched.length > 0) {
        anyOf.push({ event_type: { $in: nonInitialTitleMatched } });
      }
      if (titleMatched.has('initial') && filter.matchTrialStart === true) {
        anyOf.push({ event_type: 'initial' });
      } else if (titleMatched.has('initial')) {
        anyOf.push({
          $and: [{ event_type: 'initial' }, { period_type: { $ne: 'trial' } }],
        });
      } else if (filter.matchTrialStart === true) {
        anyOf.push({
          $and: [{ event_type: 'initial' }, { period_type: 'trial' }],
        });
      }
      clauses.push({ $or: anyOf });
    }
  }
  return { $and: clauses };
}

/** A lean ledger row with its `_id` as text; every other field as stored. */
function plainRow(
  row: Record<string, unknown>,
): GoGoPassBillingMemberLedgerRow {
  const { _id, ...fields } = row;
  return { _id: String(_id), ...fields };
}

/**
 * #6404 Part 1b: the MongoDB side of `GoGoPassBillingMemberDataPort`, and the
 * only part of the ledger's member reader that injects a model. Each read is
 * the one `GoGoPassBillingMemberDataService` sent before the move, with the
 * same filter (`gogopassBillingMemberReadFilter` over the member's id as an
 * ObjectId), projection, sort, skip, limit, `lean()` and `exec()`:
 * - the account: `User.findById(id)`, projection
 *   `'_id revenuecat_app_user_id anonymized_at'`;
 * - the page: `find`, the member-read fields, sort `{ observed_at: -1,
 *   _id: -1 }`, then `skip` and `limit`;
 * - the count: `countDocuments(filter)`;
 * - the first trial: `findOne({ $and: [filter, { period_type: 'trial' },
 *   { environment: { $ne: 'sandbox' } }] })`, projection `'observed_at'`,
 *   sort `{ observed_at: 1, _id: 1 }`;
 * - the export: `find`, the member-read fields, sort `{ observed_at: 1,
 *   _id: 1 }`.
 *
 * Each method is `async` and builds and starts its query before its first
 * `await`, so the page's three reads still start together, in the order the
 * service calls them. A read that cannot even be built rejects.
 */
@Injectable()
export class MongoGoGoPassBillingMemberDataAdapter extends GoGoPassBillingMemberDataPort {
  constructor(
    @InjectModel(GoGoPassBillingEvent.name)
    private readonly ledgerModel: Model<GoGoPassBillingEvent>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {
    super();
  }

  async findAccount(
    userId: string,
  ): Promise<GoGoPassBillingMemberAccount | null> {
    const account = (await this.userModel
      .findById(new Types.ObjectId(userId))
      .select('_id revenuecat_app_user_id anonymized_at')
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    if (!account) return null;
    return {
      ...('revenuecat_app_user_id' in account
        ? { revenuecat_app_user_id: account.revenuecat_app_user_id }
        : {}),
      ...('anonymized_at' in account
        ? { anonymized_at: account.anonymized_at }
        : {}),
    };
  }

  async memberRowsNewestFirst(
    key: GoGoPassBillingMemberRowsKey,
    skip: number,
    limit: number,
  ): Promise<GoGoPassBillingMemberLedgerRow[]> {
    const rows = (await this.ledgerModel
      .find(memberReadFilter(key))
      .select(MEMBER_READ_FIELDS)
      .sort({ observed_at: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
    return rows.map(plainRow);
  }

  async countMemberRows(key: GoGoPassBillingMemberRowsKey): Promise<number> {
    return this.ledgerModel.countDocuments(memberReadFilter(key)).exec();
  }

  async firstTrialRow(
    key: GoGoPassBillingMemberRowsKey,
  ): Promise<GoGoPassBillingMemberLedgerRow | null> {
    const row = (await this.ledgerModel
      .findOne({
        $and: [
          memberReadFilter(key),
          { period_type: 'trial' },
          { environment: { $ne: 'sandbox' } },
        ],
      })
      .select('observed_at')
      .sort({ observed_at: 1, _id: 1 })
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
    return row ? plainRow(row) : null;
  }

  async memberRowsOldestFirst(
    key: GoGoPassBillingMemberRowsKey,
  ): Promise<GoGoPassBillingMemberLedgerRow[]> {
    const rows = (await this.ledgerModel
      .find(memberReadFilter(key))
      .select(MEMBER_READ_FIELDS)
      .sort({ observed_at: 1, _id: 1 })
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
    return rows.map(plainRow);
  }

  async memberActivityRows(
    key: GoGoPassBillingMemberRowsKey,
    filter: GoGoPassBillingActivityFilter,
    limit: number,
  ): Promise<GoGoPassBillingMemberLedgerRow[]> {
    const mongoFilter = memberActivityFilter(key, filter);
    if (!mongoFilter || limit < 1) return [];
    const rows = (await this.ledgerModel
      .find(mongoFilter)
      .select(MEMBER_READ_FIELDS)
      .sort({ observed_at: -1, _id: -1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
    return rows.map(plainRow);
  }

  async countMemberActivityRows(
    key: GoGoPassBillingMemberRowsKey,
    filter: GoGoPassBillingActivityFilter,
  ): Promise<number> {
    const mongoFilter = memberActivityFilter(key, filter);
    if (!mongoFilter) return 0;
    return this.ledgerModel.countDocuments(mongoFilter).exec();
  }
}
