import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminActivityService } from '../activity/admin-activity.service';
import { subjectIdsFrom } from '../activity/admin-activity-read';
import type { AdminActor } from '../activity/admin-activity.actor';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  ADMIN_V2_TRANSACTION_RANGES,
  ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE,
  ADMIN_V2_TRANSACTION_SYSTEM_HOLD_MESSAGES,
  type AdminV2TransactionFlagSource,
  type AdminV2TransactionRow,
  type AdminV2TransactionsResponse,
} from '@gogocash/contracts';
import {
  ADMIN_FLAG_SOURCE,
  SYSTEM_FLAG_SOURCE,
  adminNoteIsCurrent,
  flagSourceOf,
  systemFlagMongoMatch,
} from 'src/common/transaction-flag-source';
import { systemFlagRemovalRefuseEnabled } from './system-flag-removal-switch';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  anomalousApprovedConversionStatusMongoMatch,
  canonicalConversionStatus,
} from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { csvCell } from 'src/common/csv-cell';
import {
  PAYOUT_DETAILS_EXPIRED_REJECTION_CODE,
  type WithdrawRejectionCode,
} from 'src/withdraw/withdraw-rejection-code';
import {
  requireObjectId,
  mongoSetUpdate,
  requireOneOf,
  requireTrimmedString,
} from 'src/common/mongo-query';
import {
  HQ_ACCESS,
  activityGeoMetadata,
  assertInScope,
  isEmptyCountryAssignment,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { dashboardRange } from '../dashboard/dashboard-range';

export interface UnifiedTransaction {
  _id: string;
  type: 'conversion' | 'withdrawal';
  user_id: string;
  amount: number;
  currency: string;
  status: string;
  date: string;
  offer_name?: string;
  flagged: boolean;
  /** #5305: who set the flag, on a flagged row only (`flagSourceOf`). */
  flag_source?: AdminV2TransactionFlagSource;
  /**
   * #4195 BE-31b: the note the admin sent with the last Flag or Remove flag,
   * as stored. Absent when none is stored, and (#5305) when the flag has
   * since moved past it.
   */
  admin_flag_reason?: string;
  /** Why the system ended a withdrawal, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
}

/** A stored row's flag fields, as the row mapping reads them. */
type StoredFlag = Parameters<typeof adminNoteIsCurrent>[0] & {
  readonly admin_flag_reason?: unknown;
};

/**
 * #4195 BE-31b: the admin's flag note as a row field, only when one is
 * stored. It is `admin_flag_reason`, written by `flagTransaction` on Flag
 * and on Remove flag, and never the system's own `flag_reason`.
 *
 * #5305 item 4: only while it still describes the row's flag
 * (`adminNoteIsCurrent`). A Remove flag note on a row the system flagged
 * again is not sent as the row's note; the record and Platform activity keep
 * it.
 */
function adminFlagNoteOf(doc: StoredFlag): {
  admin_flag_reason?: string;
} {
  const note = doc.admin_flag_reason;
  return typeof note === 'string' &&
    note.trim() !== '' &&
    adminNoteIsCurrent(doc)
    ? { admin_flag_reason: note }
    : {};
}

/** #5305: who set the row's flag, as a row field on a flagged row only. */
function flagSourceFieldOf(doc: StoredFlag): {
  flag_source?: AdminV2TransactionFlagSource;
} {
  const source = flagSourceOf(doc);
  return source ? { flag_source: source } : {};
}

/** A stored conversion or withdrawal, as `flagTransaction` reads it. */
type FlaggableRow = Record<string, unknown>;

/**
 * The reads and writes `flagTransaction` makes, which both lists share. A
 * structural type, so one path serves the conversion and withdrawal models.
 */
type FlaggableModel = {
  findById(id: Types.ObjectId): {
    lean(): { exec(): Promise<FlaggableRow | null> };
  };
  findOneAndUpdate(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { returnDocument: 'after' },
  ): { lean(): { exec(): Promise<FlaggableRow | null> } };
};

/**
 * A whole User ID, once trimmed and lower-cased: 24 hex characters, bare or
 * in the form a conversion stores its member in `aff_sub1`, `user_id:<id>`
 * (`affSub1ForUserId`).
 */
const MEMBER_ID_SEARCH = /^(?:user_id:)?([0-9a-f]{24})$/;

/**
 * #5303 review: an `aff_sub1` that names a member. Every form holds the
 * member's 24-hex id: `user_id:<id>`, and the legacy bare id, in any case or
 * spacing.
 */
const AFF_SUB_NAMES_A_MEMBER = /[0-9a-f]{24}/i;

/**
 * #5341: a MyCashback buyer's `aff_sub1`. It is the buyer's id,
 * `tmn.<phone>` (`usermycashbacks.buyerId`, prefix included; the reward
 * reconciler reads the same shape, `isMyCashbackConversion`), so part of it
 * is part of a phone number. Case and leading spaces are ignored, so no
 * spelling of the prefix escapes the personal-data check. #5536: a search
 * that is only a piece of the prefix finds no buyer by it
 * (`findsBuyerByPhone`).
 */
const MYCASHBACK_PHONE_SUB = /^\s*tmn\./i;

/**
 * #5536: the part of every MyCashback phone sub that is not the phone, as
 * `MYCASHBACK_PHONE_SUB` reads it: in lower case, after any spaces.
 */
const MYCASHBACK_PHONE_PREFIX = 'tmn.';

/** A row's id as `mapConversion` and `mapWithdrawal` write it: 24 hex. */
const ROW_ID = /^[0-9a-f]{24}$/i;

/**
 * #5423: the fields where a withdrawal keeps its member's payout account:
 * the account name and number, the wallet a crypto payout goes to, and the
 * account a payout-detail correction replaced. A bank name alone names no
 * one.
 */
const PAYOUT_ACCOUNT_FIELDS = [
  'account_name',
  'account_number',
  'address',
  'payout_correction_previous_account_name',
  'payout_correction_previous_account_number',
] as const;

/** Text with something in it once trimmed. */
function isFilledText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** One row a read returned, as the personal-data check reads it. */
export type ReadRow = Pick<AdminV2TransactionRow, '_id' | 'type'>;

/** The ids of the rows of one kind, each once, in the rows' order. */
function rowIdsOf(
  rows: readonly ReadRow[],
  type: ReadRow['type'],
): Types.ObjectId[] {
  const ids = new Set<string>();
  for (const row of rows) {
    if (row.type === type && ROW_ID.test(row._id)) {
      ids.add(row._id.toLowerCase());
    }
  }
  return [...ids].map((id) => new Types.ObjectId(id));
}

/** A phone sub as one key for its buyer: trimmed, in lower case. */
function buyerKeyOf(sub: unknown): string {
  return typeof sub === 'string' ? sub.trim().toLowerCase() : '';
}

/**
 * #5536 (founder decision, 4 Nov 2026, batch 4 item 10): whether a search
 * can find a MyCashback buyer by their phone sub. Only a search that is more
 * than a piece of `tmn.`, read trimmed and in lower case: "n", "T", ".",
 * "tmn.", "TMN." or a blank search matches the prefix every buyer's sub
 * holds, so it would name every buyer on the page, and finds none. A search
 * that reaches the phone ("tmn.0812", "0812") still does. The rest of a
 * phone sub is the phone's digits, so in effect such a search holds a digit.
 */
function findsBuyerByPhone(search: string): boolean {
  return !MYCASHBACK_PHONE_PREFIX.includes(search.trim().toLowerCase());
}

/**
 * #5341: the clauses that find a row by its person's own data, with the
 * search read as the list reads it (`buildConversionFilter`,
 * `buildWithdrawFilter`: as text, untrimmed, case ignored). On a conversion,
 * part of a MyCashback phone sub; on a withdrawal, part of the account name.
 *
 * #5536: null when the search can find no row of that kind that way, so no
 * row of it is read: a conversion, for a search that is only a piece of the
 * phone sub's prefix (`findsBuyerByPhone`). The list's page and the export
 * (`personalDataMatchesOf`) and the list's count past its last page
 * (`countsPersonalData`) all read these clauses, so they share the rule.
 */
function ownDataClauses(
  kind: 'conversion' | 'withdrawal',
  search: string,
): Record<string, unknown>[] | null {
  const text = mongoose.trusted({
    $regex: escapeRegexLiteral(search),
    $options: 'i',
  });
  if (kind === 'withdrawal') return [{ account_name: text }];
  return findsBuyerByPhone(search)
    ? [{ aff_sub1: text }, { aff_sub1: MYCASHBACK_PHONE_SUB }]
    : null;
}

/** The lists a query reads: the one its type names, or both. */
function listsReadBy(type: string | undefined): {
  conversion: boolean;
  withdrawal: boolean;
} {
  return {
    conversion: type === 'conversion' || !type,
    withdrawal: type === 'withdrawal' || !type,
  };
}

/**
 * The member a search names by a whole User ID, trimmed and lower-cased; null
 * when the search is not one. #5303: the list's controller reads the same
 * rule, so the personal-data read is written exactly when the list can find
 * a member's rows by who they are (`memberIdClauses`); no other search can
 * (`buildConversionFilter`).
 */
export function memberIdOfSearch(search: string | undefined): string | null {
  const candidate = String(search ?? '')
    .trim()
    .toLowerCase();
  return MEMBER_ID_SEARCH.exec(candidate)?.[1] ?? null;
}

/**
 * #4195 BE-31b: the clauses a search adds to find a member's rows by a whole
 * User ID; none when the search is not one. A row is the member's by its
 * `user_id`, matched exactly, and a conversion also by an `aff_sub1` that
 * holds the whole id (#5303 review: a legacy row has only that). Part of an
 * id, or a longer value, adds nothing, so it never finds a row by its
 * member. Email and username are never searched.
 */
function memberIdClauses(
  search: string,
  kind: 'conversion' | 'withdrawal',
): Record<string, unknown>[] {
  const memberId = memberIdOfSearch(search);
  if (!memberId) return [];
  const byUserId = { user_id: new Types.ObjectId(memberId) };
  return kind === 'conversion'
    ? // The id is 24 hex characters, so it is safe as a pattern as it is.
      [
        byUserId,
        { aff_sub1: mongoose.trusted({ $regex: memberId, $options: 'i' }) },
      ]
    : [byUserId];
}

/**
 * The status word the Transactions export prints. An ended withdrawal reads
 * "Expired", the word the admin pages show for it (#3473).
 */
function exportStatus(t: UnifiedTransaction): string {
  const status = String(t.status ?? '')
    .trim()
    .toLowerCase();
  if (
    status === 'rejected' &&
    t.rejection_code === PAYOUT_DETAILS_EXPIRED_REJECTION_CODE
  ) {
    return 'Expired';
  }
  return t.status;
}

/**
 * #4195 BE-31: the two filters on Transactions, as typed in
 * `packages/contracts/src/admin-v2-money-home.ts`.
 * - `range`: only rows dated inside the window of the dashboard preset with
 *   the same name (`dashboardRange`): from 00:00 Bangkok on the first of that
 *   many Bangkok days, today included, up to now, both included (#5540).
 *   Absent means all time and adds no date clause, so no row is lost for
 *   want of a date.
 * - `flagged`: "true" keeps the rows stored with `flagged: true`; absent
 *   keeps every row.
 */
type TransactionNarrowing = {
  window: { from: Date; to: Date } | null;
  flaggedOnly: boolean;
};

/**
 * Reads the two filters. The pipe already refuses any other value
 * (`TransactionQueryDto`); this stops an internal caller's misspelt value
 * from reading as another window or as every row.
 */
function transactionNarrowing(
  query: { range?: string; flagged?: string },
  now: Date,
): TransactionNarrowing {
  const range =
    query.range === undefined
      ? null
      : requireOneOf(query.range, ADMIN_V2_TRANSACTION_RANGES, 'range filter');
  if (query.flagged !== undefined) {
    requireOneOf(query.flagged, ['true'] as const, 'flagged filter');
  }
  return {
    window: range === null ? null : dashboardRange(range, now).current,
    flaggedOnly: query.flagged === 'true',
  };
}

/**
 * The clauses the two filters add to one list's filter. Each list is dated
 * by the field its rows show as `date`: a conversion by its purchase
 * (`datetime_conversion`), a withdrawal by its request (`createdAt`).
 */
function narrowingClauses(
  narrowing: TransactionNarrowing,
  dateField: 'datetime_conversion' | 'createdAt',
): Record<string, unknown> {
  const clauses: Record<string, unknown> = {};
  if (narrowing.window) {
    clauses[dateField] = mongoose.trusted({
      $gte: narrowing.window.from,
      $lte: narrowing.window.to,
    });
  }
  if (narrowing.flaggedOnly) {
    clauses.flagged = true;
  }
  return clauses;
}

@Injectable()
export class TransactionsService {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    private readonly adminActivity: AdminActivityService,
    // #5341 review round 1: who a MyCashback phone sub names, for the
    // personal-data check (`myCashbackPeopleOf`).
    @InjectModel(UserMyCashback.name)
    private readonly myCashbackModel: Model<UserMyCashback>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
  ) {}

  /**
   * #4195 BE-31: `range` and `flagged` narrow both lists before the count and
   * the page, so `total` and `totalPages` count only the rows kept. They only
   * narrow: a kept row is the row the unfiltered list shows, its amount and
   * currency as stored.
   *
   * #4195 BE-31b: each row carries the admin's flag note when one is stored,
   * and `search` also finds a member's rows by a whole User ID.
   */
  async findAll(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      type?: string;
      status?: string;
      range?: string;
      flagged?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<AdminV2TransactionsResponse> {
    const narrowing = transactionNarrowing(query, now);
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const skip = (page - 1) * limit;
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        data: [],
        meta: { total: 0, page, limit, totalPages: 0 },
      };
    }

    const lists = listsReadBy(query.type);

    let conversions: any[] = [];
    let conversionTotal = 0;
    let withdrawals: any[] = [];
    let withdrawalTotal = 0;

    if (lists.conversion) {
      const conversionFilter = this.listFilterOf(
        'conversion',
        query,
        narrowing,
        access,
      );
      [conversions, conversionTotal] = await Promise.all([
        this.conversionModel
          .find(conversionFilter)
          .sort({ datetime_conversion: -1 })
          // prod-readiness F9: bound memory. Any item at merged rank < skip+limit
          // must be within the top skip+limit of its own collection, so fetching
          // that many newest rows per collection is enough to build the page
          // after the in-memory merge/sort/slice — without loading the whole
          // (unbounded, ever-growing) collection into the API heap.
          .limit(skip + limit)
          .lean()
          .exec(),
        this.conversionModel.countDocuments(conversionFilter).exec(),
      ]);
    }

    if (lists.withdrawal) {
      const withdrawFilter = this.listFilterOf(
        'withdrawal',
        query,
        narrowing,
        access,
      );
      [withdrawals, withdrawalTotal] = await Promise.all([
        this.withdrawModel
          .find(withdrawFilter)
          .sort({ createdAt: -1 })
          // prod-readiness F9: same bounded fetch as the conversion query above.
          .limit(skip + limit)
          .lean()
          .exec(),
        this.withdrawModel.countDocuments(withdrawFilter).exec(),
      ]);
    }

    const unified = [
      ...conversions.map((c) => this.mapConversion(c)),
      ...withdrawals.map((w) => this.mapWithdrawal(w)),
    ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    const total =
      query.type === 'conversion'
        ? conversionTotal
        : query.type === 'withdrawal'
          ? withdrawalTotal
          : conversionTotal + withdrawalTotal;

    const paginated = unified.slice(skip, skip + limit);

    return {
      data: paginated,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findOne(id: string, access: AdminGeoAccess = HQ_ACCESS) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`Transaction ${id} not found`);
    }

    const conversion = await this.conversionModel.findById(id).lean().exec();
    if (conversion) {
      assertInScope(marketCodesOf(conversion), access.countrySet);
      return { ...this.mapConversion(conversion), raw: conversion };
    }

    const withdrawal = await this.withdrawModel.findById(id).lean().exec();
    if (withdrawal) {
      assertInScope(marketCodesOf(withdrawal), access.countrySet);
      return { ...this.mapWithdrawal(withdrawal), raw: withdrawal };
    }

    throw new NotFoundException(`Transaction ${id} not found`);
  }

  /**
   * #5341 (founder decision, 3 Nov 2026): a search that finds a person's
   * rows by their own data, and not by a whole User ID, is a personal-data
   * read too. That is part of a MyCashback buyer's phone sub (`tmn.<phone>`,
   * `MYCASHBACK_PHONE_SUB`) on a conversion, or part of the account name on a
   * withdrawal. #5536: on a conversion, only by a search that is more than a
   * piece of `tmn.` (`ownDataClauses`); "n", "T" or "." reads no conversion
   * again and names no buyer.
   *
   * Review round 1: this checks only `rows`, the rows the read returned (the
   * page, or the file), so the entry names the people whose rows the admin
   * was sent, and no one else. Each row is read again by its id, beside the
   * clause the list reads the search with: an `_id` index read of at most 100
   * ids, with only the fields it names people by.
   *
   * Null when none of those rows matches that way, and when nothing is
   * checked: no search, a whole User ID (logged by its member,
   * `memberIdOfSearch`), or no row (review round 2: a list page past the
   * last one is checked by its count, `countsPersonalData`; an empty file is
   * a search that found nothing). Otherwise the people of the matching
   * rows, each once, in the rows' order, to the read log's cap of 200:
   * - a withdrawal: its member (`user_id`);
   * - a buyer's row: the MyCashback account its sub names and the member who
   *   linked that account (`myCashbackPeopleOf`), after the member a
   *   claim-attach gave the row, if one did (`user_id`, #3103: the only
   *   writer that sets one on a buyer's row; ingestion reads a member only
   *   from `user_id:<id>`).
   * It is empty when the only rows that match are buyers' rows whose sub
   * names no stored account: the entry is still written, naming no one.
   */
  async personalDataMatchesOf(
    search: string | undefined,
    rows: readonly ReadRow[],
  ): Promise<{ subjectIds: string[] } | null> {
    if (!search || memberIdOfSearch(search)) return null;
    const conversionIds = rowIdsOf(rows, 'conversion');
    const withdrawalIds = rowIdsOf(rows, 'withdrawal');
    const conversionClauses = ownDataClauses('conversion', search);
    const withdrawalClauses = ownDataClauses('withdrawal', search);
    const [conversions, withdrawals] = await Promise.all([
      conversionClauses && conversionIds.length > 0
        ? this.conversionModel
            .find(
              {
                $and: [
                  { _id: mongoose.trusted({ $in: conversionIds }) },
                  ...conversionClauses,
                ],
              },
              { user_id: 1, aff_sub1: 1 },
            )
            .lean()
            .exec()
        : [],
      withdrawalClauses && withdrawalIds.length > 0
        ? this.withdrawModel
            .find(
              {
                $and: [
                  { _id: mongoose.trusted({ $in: withdrawalIds }) },
                  ...withdrawalClauses,
                ],
              },
              { user_id: 1 },
            )
            .lean()
            .exec()
        : [],
    ]);
    if (conversions.length === 0 && withdrawals.length === 0) return null;
    const buyers = await this.myCashbackPeopleOf(
      conversions.map((row) => row.aff_sub1),
    );
    const peopleOfRow = new Map<string, unknown[]>();
    for (const row of conversions) {
      peopleOfRow.set(`conversion:${String(row._id)}`, [
        row.user_id,
        ...(buyers.get(buyerKeyOf(row.aff_sub1)) ?? []),
      ]);
    }
    for (const row of withdrawals) {
      peopleOfRow.set(`withdrawal:${String(row._id)}`, [row.user_id]);
    }
    const people = rows.flatMap(
      (row) => peopleOfRow.get(`${row.type}:${row._id.toLowerCase()}`) ?? [],
    );
    // Each once, as hex, to the read log's own cap (`subjectIdsFrom`).
    return { subjectIds: subjectIdsFrom(people.map((id) => ({ _id: id }))) };
  }

  /**
   * #5341 review round 2: whether a list read's count counts a row found by
   * a person's own data. A page past the last one sends no row, but its
   * count still says how many rows the search finds under the list's
   * filters: a whole phone number or name past the last page tells how many
   * of that person's rows there are, and beside `status` or `range` how many
   * are approved, or recent. A searched count is an existence check (#4361
   * BE-02, #5041), so the controller logs such a count as it logs the rows
   * (`personalDataMatchesOf`).
   *
   * One read for each list the query reads: the list's own filter
   * (`listFilterOf`, at the clock the list read), beside the clauses that
   * find a row by its person's own data (`ownDataClauses`), for at most one
   * row and only its id. False when nothing is checked: no search, a whole
   * User ID (logged by its member, `memberIdOfSearch`), or an admin with no
   * country, who lists nothing. A read that fails fails the check. It takes
   * the list's query as sent; its page and size are not read, as the count
   * is the whole list's. #5536: a search that is only a piece of the `tmn.`
   * prefix reads no conversion, as it finds no buyer (`ownDataClauses`).
   */
  async countsPersonalData(
    query: {
      page?: string;
      limit?: string;
      search?: string;
      type?: string;
      status?: string;
      range?: string;
      flagged?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<boolean> {
    const { search } = query;
    if (!search || memberIdOfSearch(search)) return false;
    const narrowing = transactionNarrowing(query, now);
    if (isEmptyCountryAssignment(access.countrySet)) return false;
    const lists = listsReadBy(query.type);
    const conversionClauses = ownDataClauses('conversion', search);
    const withdrawalClauses = ownDataClauses('withdrawal', search);
    const [conversions, withdrawals] = await Promise.all([
      lists.conversion && conversionClauses
        ? this.conversionModel
            .find(
              {
                $and: [
                  this.listFilterOf('conversion', query, narrowing, access),
                  ...conversionClauses,
                ],
              },
              { _id: 1 },
            )
            .limit(1)
            .lean()
            .exec()
        : [],
      lists.withdrawal && withdrawalClauses
        ? this.withdrawModel
            .find(
              {
                $and: [
                  this.listFilterOf('withdrawal', query, narrowing, access),
                  ...withdrawalClauses,
                ],
              },
              { _id: 1 },
            )
            .limit(1)
            .lean()
            .exec()
        : [],
    ]);
    return conversions.length > 0 || withdrawals.length > 0;
  }

  /**
   * #5423: whether one transaction as `findOne` answers it holds a person's
   * own data in its stored row (`raw`), and who that row names; null when it
   * holds none. Opening such a row is a personal-data read, as a list or an
   * export of it is (#5341).
   * - A conversion whose `aff_sub1` is a MyCashback phone sub
   *   (`MYCASHBACK_PHONE_SUB`, read as the list reads it): the member a claim
   *   gave the row, if one did, then the MyCashback account the sub names and
   *   the member who linked that account (`myCashbackPeopleOf`), the people
   *   `personalDataMatchesOf` names for such a row. A sub that names no
   *   stored account names no one, and still counts: the row holds the phone.
   * - A withdrawal that keeps any part of its member's payout account
   *   (`PAYOUT_ACCOUNT_FIELDS`): its member.
   * #5536: only the people; the entry names the opened record as its entity
   * (`recordReadOf`). A lookup that fails fails the check.
   */
  async personalDataOfRecord(record: {
    type: 'conversion' | 'withdrawal';
    raw: unknown;
  }): Promise<{ subjectIds: string[] } | null> {
    const row = (record.raw ?? {}) as Record<string, unknown>;
    if (record.type === 'withdrawal') {
      // Its member (`user_id`), as hex, when the row names one.
      return PAYOUT_ACCOUNT_FIELDS.some((field) => isFilledText(row[field]))
        ? { subjectIds: subjectIdsFrom([{ _id: row.user_id }]) }
        : null;
    }
    const sub = row.aff_sub1;
    if (typeof sub !== 'string' || !MYCASHBACK_PHONE_SUB.test(sub)) {
      return null;
    }
    const buyers = await this.myCashbackPeopleOf([sub]);
    const people = [row.user_id, ...(buyers.get(buyerKeyOf(sub)) ?? [])];
    // Each once, as hex (`subjectIdsFrom`).
    return { subjectIds: subjectIdsFrom(people.map((id) => ({ _id: id }))) };
  }

  /**
   * #4195 BE-31: the export reads the list's filters, `range` and `flagged`
   * included, through the same `findAll` at the same `now`. It still asks for
   * 10000 rows, which `findAll` cuts to 100: left as it is, an owner decision
   * on #4195.
   *
   * #5341: it also answers the number of rows in the file and, for the
   * personal-data check, the id and kind of each row in it.
   */
  async exportCsv(
    query: {
      search?: string;
      type?: string;
      status?: string;
      range?: string;
      flagged?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<{ csv: string; rowCount: number; rows: ReadRow[] }> {
    const result = await this.findAll(
      {
        ...query,
        page: '1',
        limit: '10000',
      },
      access,
      now,
    );

    const header =
      '_id,type,user_id,amount,currency,status,date,offer_name,flagged';
    const rows = result.data.map((t) =>
      [
        t._id,
        t.type,
        t.user_id,
        t.amount,
        t.currency,
        exportStatus(t),
        t.date,
        t.offer_name ?? '',
        t.flagged,
      ]
        .map(csvCell)
        .join(','),
    );

    return {
      csv: [header, ...rows].join('\n'),
      rowCount: rows.length,
      rows: result.data.map(({ _id, type }) => ({ _id, type })),
    };
  }

  /**
   * #5341 review round 1: who the MyCashback phone subs name, by each sub's
   * key (`buyerKeyOf`). No writer sets a conversion's `user_id` from a `tmn.`
   * sub, so a buyer is named by the MyCashback account whose `buyerId` is the
   * sub (prefix included), then by the member who linked that account
   * (`users.mycashback_linked_ids`): the join the reward reconciler reads
   * (`readMyCashbackLinks`). A released link is emptied, so it names no one.
   * A sub that names no stored account names no one. Both are index reads:
   * the unique `buyerId`, and `uniq_user_mycashback_linked_id`, whose partial
   * filter the query repeats so the index can answer it.
   */
  private async myCashbackPeopleOf(
    subs: readonly unknown[],
  ): Promise<Map<string, Types.ObjectId[]>> {
    const people = new Map<string, Types.ObjectId[]>();
    // Each sub trimmed, as stored and in lower case.
    const buyerIds = [
      ...new Set(
        subs.flatMap((sub) =>
          typeof sub === 'string' ? [sub.trim(), sub.trim().toLowerCase()] : [],
        ),
      ),
    ];
    if (buyerIds.length === 0) return people;
    const accounts = await this.myCashbackModel
      .find({ buyerId: mongoose.trusted({ $in: buyerIds }) }, { buyerId: 1 })
      .lean()
      .exec();
    if (accounts.length === 0) return people;
    const owners = await this.userModel
      .find(
        {
          'mycashback_linked_ids.0': mongoose.trusted({ $exists: true }),
          mycashback_linked_ids: mongoose.trusted({
            $in: accounts.map((account) => account._id),
          }),
        },
        { mycashback_linked_ids: 1 },
      )
      .lean()
      .exec();
    const ownersOf = new Map<string, Types.ObjectId[]>();
    for (const owner of owners) {
      for (const accountId of owner.mycashback_linked_ids ?? []) {
        const key = String(accountId);
        ownersOf.set(key, [...(ownersOf.get(key) ?? []), owner._id]);
      }
    }
    for (const account of accounts) {
      const key = buyerKeyOf(account.buyerId);
      people.set(key, [
        ...(people.get(key) ?? []),
        account._id,
        ...(ownersOf.get(String(account._id)) ?? []),
      ]);
    }
    return people;
  }

  /**
   * `PUT /admin/transactions/:id/flag`: an admin's Flag or Remove flag, with
   * a note.
   *
   * #5305:
   * - Flag on a row that is not flagged is the admin's own flag
   *   (`flag_source: 'admin'`). On a row that is already flagged it only adds
   *   the note and the flag keeps its source, so a system hold never becomes
   *   an admin's flag that an admin may remove. The stamp is written only
   *   while the row is still not flagged, so a system flag that lands between
   *   the read and the write is never relabelled.
   * - Remove flag clears the source with the flag. With
   *   `SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED=1`, Remove flag on a flag the
   *   system set is refused (`refuseSystemFlagRemoval`): the row is not
   *   written, and the write is guarded on the flag not being the system's,
   *   so one that lands after the read is refused, not removed. Off, any
   *   flag is removed, as before.
   * - Each write keeps the `flagged` value the note was sent with
   *   (`admin_flag_reason_flagged`), so a note the flag moves past later is
   *   not sent as the row's note (`adminNoteIsCurrent`).
   * - Every event names the row's market and the admin's scope
   *   (`activityGeoMetadata`), so a country admin sees it in Platform
   *   activity, and whose flag it set or removed (`flag_source`).
   */
  async flagTransaction(
    id: string,
    type: string,
    flagged: boolean,
    reason: string,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    if (!Types.ObjectId.isValid(id)) {
      throw new NotFoundException(`Transaction ${id} not found`);
    }
    const objectId = requireObjectId(id);
    const txType = requireOneOf(
      type,
      ['conversion', 'withdrawal'] as const,
      'transaction type',
    );

    // #1714 — the note is ADDITIVE. `flag_reason` is machine-owned forensic
    // data (quarantine causes like amount_out_of_range): it is equality-matched
    // by applyPostbackIntegrityQuarantine and hashed into the provisional
    // score's source payload, so writing admin free text over it destroyed the
    // forensic record and changed source_payload_hash on a routine note. This
    // path must never carry a flag_reason key in any form.
    const adminFlagReason = requireTrimmedString(reason, 500, 'flag reason');

    const model = (txType === 'conversion'
      ? this.conversionModel
      : this.withdrawModel) as unknown as FlaggableModel;
    const notFound = () =>
      new NotFoundException(
        `${txType === 'conversion' ? 'Conversion' : 'Withdrawal'} ${id} not found`,
      );

    const existing = await model.findById(objectId).lean().exec();
    if (!existing) throw notFound();
    assertInScope(marketCodesOf(existing), access.countrySet);

    const refuseSystemFlag = !flagged && systemFlagRemovalRefuseEnabled();
    const refuse = (row: FlaggableRow) =>
      this.refuseSystemFlagRemoval({
        txType,
        id,
        row,
        adminFlagReason,
        actor,
        access,
      });
    if (refuseSystemFlag && flagSourceOf(existing) === SYSTEM_FLAG_SOURCE) {
      return refuse(existing);
    }

    const note = {
      flagged,
      admin_flag_reason: adminFlagReason,
      admin_flag_reason_flagged: flagged,
    };
    const after = { returnDocument: 'after' } as const;
    let result: FlaggableRow | null;
    if (flagged) {
      result =
        (await model
          .findOneAndUpdate(
            { _id: objectId, flagged: mongoose.trusted({ $ne: true }) },
            mongoSetUpdate({ ...note, flag_source: ADMIN_FLAG_SOURCE }),
            after,
          )
          .lean()
          .exec()) ??
        (await model
          .findOneAndUpdate({ _id: objectId }, mongoSetUpdate(note), after)
          .lean()
          .exec());
    } else {
      result = await model
        .findOneAndUpdate(
          refuseSystemFlag
            ? { _id: objectId, $nor: [systemFlagMongoMatch()] }
            : { _id: objectId },
          { ...mongoSetUpdate(note), $unset: { flag_source: 1 } },
          after,
        )
        .lean()
        .exec();
      if (!result && refuseSystemFlag) {
        // Matched nothing: the row is gone, or the system flagged it after
        // the read.
        const current = await model.findById(objectId).lean().exec();
        if (current) return refuse(current);
      }
    }
    if (!result) throw notFound();

    // Durable forensic record BEFORE the mutation returns: actor, entity and
    // note. append propagates failure by contract, so a privileged flag can
    // never report success after silently losing its audit trail.
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'transaction.flag',
      entity_type: txType,
      entity_id: id,
      summary: flagged
        ? `Flagged ${txType} with an admin note`
        : `Unflagged ${txType} with an admin note`,
      metadata: {
        flagged,
        admin_flag_reason: adminFlagReason,
        // On a Flag, who holds the flag now; on a Remove flag, whose flag it
        // removed.
        flag_source: flagSourceOf(flagged ? result : existing),
        ...activityGeoMetadata(marketCodesOf(existing), access),
      },
    });
    return txType === 'conversion'
      ? this.mapConversion(result)
      : this.mapWithdrawal(result);
  }

  /**
   * #5305: refuses an admin's Remove flag on a flag the system set. Platform
   * activity records the refusal first, with the row's market so a country
   * admin sees it, and a refusal that cannot be recorded fails as it is. Then
   * the route answers 409 with the code the admin branches on and words for
   * the row's type. Nothing on the row is written.
   */
  private async refuseSystemFlagRemoval(input: {
    txType: 'conversion' | 'withdrawal';
    id: string;
    row: FlaggableRow;
    adminFlagReason: string;
    actor: AdminActor;
    access: AdminGeoAccess;
  }): Promise<never> {
    const { txType, id, row, adminFlagReason, actor, access } = input;
    const systemReason =
      typeof row.flag_reason === 'string' && row.flag_reason.trim() !== ''
        ? { flag_reason: row.flag_reason }
        : {};
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'transaction.flag_refused',
      entity_type: txType,
      entity_id: id,
      summary: `Refused to remove the system's flag on a ${txType}`,
      metadata: {
        flagged: false,
        admin_flag_reason: adminFlagReason,
        flag_source: SYSTEM_FLAG_SOURCE,
        ...systemReason,
        refusal: ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE,
        ...activityGeoMetadata(marketCodesOf(row), access),
      },
    });
    throw new ConflictException({
      code: ADMIN_V2_TRANSACTION_SYSTEM_HOLD_CODE,
      message: ADMIN_V2_TRANSACTION_SYSTEM_HOLD_MESSAGES[txType],
    });
  }

  /**
   * The filter one list reads for a query: its search and status, the two
   * narrowing filters (#4195 BE-31), in the admin's scope. `findAll` and the
   * count check (`countsPersonalData`, #5341 review round 2) read this one.
   */
  private listFilterOf(
    kind: 'conversion' | 'withdrawal',
    query: { search?: string; status?: string },
    narrowing: TransactionNarrowing,
    access: AdminGeoAccess,
  ): Record<string, any> {
    return kind === 'conversion'
      ? mergeMarketScope(
          {
            ...this.buildConversionFilter(query.search, query.status),
            ...narrowingClauses(narrowing, 'datetime_conversion'),
          },
          access.countrySet,
        )
      : mergeMarketScope(
          {
            ...this.buildWithdrawFilter(query.search, query.status),
            ...narrowingClauses(narrowing, 'createdAt'),
          },
          access.countrySet,
        );
  }

  private buildConversionFilter(
    search?: string,
    status?: string,
  ): Record<string, any> {
    const filter: Record<string, any> = {};

    if (status) {
      // Asking for "approved" must also return legacy rows stored as `paid`.
      const canonical = canonicalConversionStatus(status);
      filter.conversion_status =
        canonical === 'approved'
          ? // Tolerant: mapConversion() canonicalises for display, so an
            // anomalous 'Approved' / '  PAID  ' row shows as Approved in the
            // unfiltered list and CSV. An exact filter would then remove the
            // very row the page just showed. Paginated operator endpoint, not
            // an unscoped high-volume read, so the regex is affordable here.
            anomalousApprovedConversionStatusMongoMatch()
          : status;
    }

    if (search) {
      const safeSearch = escapeRegexLiteral(search);
      filter.$or = [
        { offer_name: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
        // #5303 review: part of an affiliate sub finds a row only when that
        // sub names no member (a guest click, a MyCashback buyer). A sub that
        // names one is found by the whole User ID alone, which is logged, so
        // part of an id, or `user_id:` and part of one, never lists a
        // member's rows unlogged.
        {
          $and: [
            {
              aff_sub1: mongoose.trusted({ $regex: safeSearch, $options: 'i' }),
            },
            { aff_sub1: mongoose.trusted({ $not: AFF_SUB_NAMES_A_MEMBER }) },
          ],
        },
        ...memberIdClauses(search, 'conversion'),
      ];
    }

    return filter;
  }

  private buildWithdrawFilter(
    search?: string,
    status?: string,
  ): Record<string, any> {
    const filter: Record<string, any> = {};

    if (status) {
      filter.status = status;
    }

    if (search) {
      const safeSearch = escapeRegexLiteral(search);
      filter.$or = [
        {
          account_name: mongoose.trusted({ $regex: safeSearch, $options: 'i' }),
        },
        { bank_name: mongoose.trusted({ $regex: safeSearch, $options: 'i' }) },
        ...memberIdClauses(search, 'withdrawal'),
      ];
    }

    return filter;
  }

  private mapConversion(c: any): UnifiedTransaction {
    return {
      _id: c._id?.toString(),
      type: 'conversion',
      user_id: c.user_id?.toString() ?? '',
      amount: c.payout ?? 0,
      currency: c.currency ?? 'THB',
      // One label in the table and the CSV export — never a stray "paid" row
      // sitting next to "approved" rows that mean the same thing.
      status: canonicalConversionStatus(c.conversion_status),
      date:
        c.datetime_conversion?.toISOString?.() ??
        String(c.datetime_conversion ?? ''),
      offer_name: c.offer_name,
      flagged: c.flagged ?? false,
      ...flagSourceFieldOf(c),
      ...adminFlagNoteOf(c),
    };
  }

  private mapWithdrawal(w: any): UnifiedTransaction {
    return {
      _id: w._id?.toString(),
      type: 'withdrawal',
      user_id: w.user_id?.toString() ?? '',
      amount: w.amount_total ?? 0,
      currency: w.currency ?? 'THB',
      status: w.status ?? '',
      date: w.createdAt?.toISOString?.() ?? String(w.createdAt ?? ''),
      flagged: w.flagged ?? false,
      ...flagSourceFieldOf(w),
      ...adminFlagNoteOf(w),
      rejection_code: w.rejection_code,
    };
  }
}
