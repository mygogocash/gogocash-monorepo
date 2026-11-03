import { Injectable, NotFoundException } from '@nestjs/common';
import { AdminActivityService } from '../activity/admin-activity.service';
import { subjectIdsFrom } from '../activity/admin-activity-read';
import type { AdminActor } from '../activity/admin-activity.actor';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  ADMIN_V2_TRANSACTION_RANGES,
  type AdminV2TransactionsResponse,
} from '@gogocash/contracts';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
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
  /**
   * #4195 BE-31b: the note the admin sent with the last Flag or Remove flag,
   * as stored. Absent when none is stored.
   */
  admin_flag_reason?: string;
  /** Why the system ended a withdrawal, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
}

/**
 * #4195 BE-31b: the admin's flag note as a row field, only when one is
 * stored. It is `admin_flag_reason`, written by `flagTransaction` on Flag
 * and on Remove flag, and never the system's own `flag_reason`.
 */
function adminFlagNoteOf(doc: { admin_flag_reason?: unknown }): {
  admin_flag_reason?: string;
} {
  const note = doc.admin_flag_reason;
  return typeof note === 'string' && note.trim() !== ''
    ? { admin_flag_reason: note }
    : {};
}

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
 * spelling of the prefix escapes the personal-data check.
 */
const MYCASHBACK_PHONE_SUB = /^\s*tmn\./i;

/**
 * #5341: the most rows `personalDataMatchesOf` reads from each list, newest
 * first, for the members it names. It is the read log's own cap on the
 * members one entry names (`subjectIdsFrom`).
 */
const PERSONAL_DATA_MATCH_ROWS = 200;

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
      [byUserId, { aff_sub1: { $regex: memberId, $options: 'i' } }]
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
 *   the same name (`dashboardRange`): from now minus that many days of 24
 *   hours, up to now, both included. Absent means all time and adds no date
 *   clause, so no row is lost for want of a date.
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

/** The lists a `type` reads: both when it is absent. */
function listsRead(type: string | undefined): {
  conversions: boolean;
  withdrawals: boolean;
} {
  return {
    conversions: type === 'conversion' || !type,
    withdrawals: type === 'withdrawal' || !type,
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
    clauses[dateField] = {
      $gte: narrowing.window.from,
      $lte: narrowing.window.to,
    };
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

    const lists = listsRead(query.type);

    let conversions: any[] = [];
    let conversionTotal = 0;
    let withdrawals: any[] = [];
    let withdrawalTotal = 0;

    if (lists.conversions) {
      const conversionFilter = this.conversionListFilter(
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

    if (lists.withdrawals) {
      const withdrawFilter = this.withdrawListFilter(query, narrowing, access);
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
   * withdrawal. This reads the rows the list's own filter finds (search,
   * type, status, both filters and the admin's countries, at the same `now`)
   * that also match that way, so it finds exactly the rows the list can
   * answer by a person's own data.
   *
   * Null when no row matches that way, and when nothing is checked: no
   * search, a whole User ID (logged by its member, `memberIdOfSearch`), or an
   * admin with no country. Otherwise the members of those rows, each once:
   * the conversions' first, then the withdrawals', each list newest first and
   * read to at most 200 rows. A MyCashback buyer with no member account adds
   * no id, so the list can be empty while a row matched.
   */
  async personalDataMatchesOf(
    query: {
      search?: string;
      type?: string;
      status?: string;
      range?: string;
      flagged?: string;
    },
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<{ memberIds: string[] } | null> {
    const narrowing = transactionNarrowing(query, now);
    if (
      !query.search ||
      memberIdOfSearch(query.search) ||
      isEmptyCountryAssignment(access.countrySet)
    ) {
      return null;
    }
    // The text clause the list itself reads (`buildConversionFilter`,
    // `buildWithdrawFilter`): the search as text, case ignored.
    const text = {
      $regex: escapeRegexLiteral(query.search),
      $options: 'i',
    };
    const lists = listsRead(query.type);
    const [conversions, withdrawals] = await Promise.all([
      lists.conversions
        ? this.conversionModel
            .find(
              {
                $and: [
                  this.conversionListFilter(query, narrowing, access),
                  { aff_sub1: text },
                  { aff_sub1: MYCASHBACK_PHONE_SUB },
                ],
              },
              { user_id: 1 },
            )
            .sort({ datetime_conversion: -1 })
            .limit(PERSONAL_DATA_MATCH_ROWS)
            .lean()
            .exec()
        : [],
      lists.withdrawals
        ? this.withdrawModel
            .find(
              {
                $and: [
                  this.withdrawListFilter(query, narrowing, access),
                  { account_name: text },
                ],
              },
              { user_id: 1 },
            )
            .sort({ createdAt: -1 })
            .limit(PERSONAL_DATA_MATCH_ROWS)
            .lean()
            .exec()
        : [],
    ]);
    const matched = [...conversions, ...withdrawals];
    if (matched.length === 0) return null;
    return { memberIds: subjectIdsFrom(matched, 'user_id') };
  }

  /**
   * #4195 BE-31: the export reads the list's filters, `range` and `flagged`
   * included, through the same `findAll` at the same `now`. It still asks for
   * 10000 rows, which `findAll` cuts to 100: left as it is, an owner decision
   * on #4195.
   *
   * #5341: it also answers the number of rows in the file, for the
   * personal-data read the controller writes when the export is searched for
   * a person.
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
  ): Promise<{ csv: string; rowCount: number }> {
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

    return { csv: [header, ...rows].join('\n'), rowCount: rows.length };
  }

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
    const update = mongoSetUpdate({
      flagged,
      admin_flag_reason: adminFlagReason,
    });

    // Durable forensic record BEFORE the mutation returns: actor, entity and
    // note. append propagates failure by contract, so a privileged flag can
    // never report success after silently losing its audit trail.
    const audit = async () => {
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
        metadata: { flagged, admin_flag_reason: adminFlagReason },
      });
    };

    if (txType === 'conversion') {
      const existing = await this.conversionModel
        .findById(objectId)
        .lean()
        .exec();
      if (!existing) {
        throw new NotFoundException(`Conversion ${id} not found`);
      }
      assertInScope(marketCodesOf(existing), access.countrySet);
      const result = await this.conversionModel
        .findByIdAndUpdate(objectId, update, { returnDocument: 'after' })
        .lean()
        .exec();
      if (!result) {
        throw new NotFoundException(`Conversion ${id} not found`);
      }
      await audit();
      return this.mapConversion(result);
    }

    if (txType === 'withdrawal') {
      const existing = await this.withdrawModel
        .findById(objectId)
        .lean()
        .exec();
      if (!existing) {
        throw new NotFoundException(`Withdrawal ${id} not found`);
      }
      assertInScope(marketCodesOf(existing), access.countrySet);
      const result = await this.withdrawModel
        .findByIdAndUpdate(objectId, update, { returnDocument: 'after' })
        .lean()
        .exec();
      if (!result) {
        throw new NotFoundException(`Withdrawal ${id} not found`);
      }
      await audit();
      return this.mapWithdrawal(result);
    }

    throw new NotFoundException(`Unknown transaction type: ${type}`);
  }

  /**
   * The filter the list reads conversions with: the search, the status and
   * both filters, in the admin's countries. #5341: `personalDataMatchesOf`
   * reads the same, so the two cannot drift apart.
   */
  private conversionListFilter(
    query: { search?: string; status?: string },
    narrowing: TransactionNarrowing,
    access: AdminGeoAccess,
  ): Record<string, any> {
    return mergeMarketScope(
      {
        ...this.buildConversionFilter(query.search, query.status),
        ...narrowingClauses(narrowing, 'datetime_conversion'),
      },
      access.countrySet,
    );
  }

  /** The same for withdrawals. */
  private withdrawListFilter(
    query: { search?: string; status?: string },
    narrowing: TransactionNarrowing,
    access: AdminGeoAccess,
  ): Record<string, any> {
    return mergeMarketScope(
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
        { offer_name: { $regex: safeSearch, $options: 'i' } },
        // #5303 review: part of an affiliate sub finds a row only when that
        // sub names no member (a guest click, a MyCashback buyer). A sub that
        // names one is found by the whole User ID alone, which is logged, so
        // part of an id, or `user_id:` and part of one, never lists a
        // member's rows unlogged.
        {
          $and: [
            { aff_sub1: { $regex: safeSearch, $options: 'i' } },
            { aff_sub1: { $not: AFF_SUB_NAMES_A_MEMBER } },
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
        { account_name: { $regex: safeSearch, $options: 'i' } },
        { bank_name: { $regex: safeSearch, $options: 'i' } },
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
      ...adminFlagNoteOf(w),
      rejection_code: w.rejection_code,
    };
  }
}
