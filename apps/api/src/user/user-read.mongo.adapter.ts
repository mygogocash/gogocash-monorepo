import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ADMIN_V2_LOOKUP_PAGE_SIZE } from '@gogocash/contracts';
import { Types, type Model } from 'mongoose';

import {
  mergeMarketScope,
  mergeMemberMarketScope,
} from '../admin/scope/admin-geo-scope';
import { ADMIN_V2_SUMMARY_MAX_TIME_MS } from '../admin/summary/admin-v2-summary';
import { escapeRegexLiteral } from '../common/escape-regex';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  mongoIn,
} from '../common/mongo-query';
import { buildMyCashbackLinkOwnerFilter } from './mycashback-link';
import { User, type UserDocument } from './schemas/user.schema';
import {
  UserReadPort,
  type AdminLookupMemberQuery,
  type AdminLookupMemberRow,
  type ExactMemberLookupQuery,
  type ExactMemberLookupRow,
  type MemberTextSearch,
  type UniversalSearchMemberClause,
  type UniversalSearchMemberRow,
  type UserActivityMemberRow,
  type UserClaimAttachMemberRow,
  type UserEmailVerifiedRow,
  type UserGoGoPassMemberRow,
  type UserLinkedMyCashbackRow,
  type UserLivenessRow,
  type UserMarketRow,
  type UserMemberSummaryRow,
  type UserMergeLinkRow,
  type UserMyCashbackClaimSubjectRow,
  type UserTermsAcceptanceRow,
} from './user-read.port';
import type { AdminCountrySet } from '../admin/scope/admin-geo-scope';

/**
 * The same 2 seconds ProductAccessGate puts on its switch read. The member
 * read used this bound before the move (`GATE_READ_MAX_TIME_MS`).
 */
const USER_MARKET_READ_MAX_TIME_MS = 2_000;

/** The same 5 seconds AdminGoGoPassService puts on its member read. */
const GOGOPASS_MEMBER_READ_MAX_TIME_MS = 5_000;

/** Admin lookup reads one past the page, so the caller can say there is more. */
const ADMIN_LOOKUP_READ_LIMIT = ADMIN_V2_LOOKUP_PAGE_SIZE + 1;

/** The same 3 seconds the admin lookup and universal search put on a user read. */
const ADMIN_LIST_READ_MAX_TIME_MS = 3_000;

/** Exact member lookup stops after a second hit, so two rows means ambiguous. */
const EXACT_LOOKUP_READ_LIMIT = 2;

const ADMIN_LOOKUP_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  mobile: 1,
  verified_phone_e164: 1,
  market: 1,
  disabled: 1,
} as const;

const MEMBER_MARKET_PROJECTION = { _id: 1, market: 1 } as const;

const EXACT_LOOKUP_PROJECTION = {
  _id: 1,
  username: 1,
  disabled: 1,
  wallet_frozen: 1,
  wallet_frozen_at: 1,
} as const;

const UNIVERSAL_SEARCH_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  mobile: 1,
  verified_phone_e164: 1,
  market: 1,
} as const;

const ID_ONLY_PROJECTION = { _id: 1 } as const;

/** `_id` stays because a projection that omits it still returns it. */
const LINKED_MYCASHBACK_PROJECTION = { mycashback_linked_ids: 1 } as const;

/** An email or phone prefix, anchored and escaped, case kept. */
function anchoredPrefix(value: string): { $regex: string } {
  return { $regex: `^${escapeRegexLiteral(value)}` };
}

/**
 * Email and username contains, unanchored, escaped, case-insensitive, trimmed.
 * The same pair membership and subscriptions built before the move.
 */
function emailOrUsernameContains(text: string): {
  $or: Record<string, unknown>[];
} {
  return {
    $or: [
      { email: mongoCaseInsensitiveRegex(text) },
      { username: mongoCaseInsensitiveRegex(text) },
    ],
  };
}

const TERMS_ACCEPTANCE_SELECT =
  'terms_version_accepted terms_content_sha256_accepted terms_accepted_at age_attested_at';

const GOGOPASS_MEMBER_SELECT = '_id username market anonymized_at';

/** The same columns MemberSummaryService selects. Contact fields stay off. */
const MEMBER_SUMMARY_SELECT = [
  'market',
  'createdAt',
  'disabled',
  'wallet_frozen',
  'membership_tier',
  'merged_into_user_id',
  'anonymized_at',
  'email_verified',
  'verified_phone_e164',
  'mycashback_linked_ids',
  'deletion_scheduled_for',
].join(' ');

const ACTIVITY_MEMBER_SELECT = '_id market';

const CLAIM_SUBJECT_FIELDS = [
  'market',
  'country',
  'disabled',
  'anonymized_at',
  'deletion_requested_at',
] as const;

function plainClaimSubject(
  doc: UserMyCashbackClaimSubjectRow & Record<string, unknown>,
): UserMyCashbackClaimSubjectRow {
  const row: Record<string, unknown> = { _id: doc._id };
  for (const field of CLAIM_SUBJECT_FIELDS) {
    if (doc[field] !== undefined) row[field] = doc[field];
  }
  // A select wider than these fields must show up on the row. Hiding it
  // here would let that read pass the contract.
  for (const key of Object.keys(doc)) {
    if (key === '_id' || Object.prototype.hasOwnProperty.call(row, key)) {
      continue;
    }
    if (key.startsWith('_') || key.startsWith('$')) continue;
    if (typeof doc[key] === 'function') continue;
    row[key] = doc[key];
  }
  return row as UserMyCashbackClaimSubjectRow;
}

/**
 * `UserReadPort` on MongoDB, the `users` collection (#6399 Part 0). Each
 * method sends the command the caller sent before the move:
 * - `existsById`: `exists({ _id: ObjectId })`, which is a find of `_id`
 *   only, limit 1.
 * - `findMarketById`: `findById(id).select({ market: 1 }).maxTimeMS(2000).lean()`.
 * - `findEmailVerifiedById`: `findById(id).select({ email_verified: 1 }).lean()`.
 * - `findTermsAcceptanceById`: the Terms select, lean.
 * - `findGoGoPassMemberById`: the GoGoPass select, lean, `maxTimeMS` 5000.
 * - `findMyCashbackClaimSubjectById`: the claim select, hydrated, then a plain row.
 * - `findMemberSummaryById`: `findOne({ _id })` with the summary select, lean.
 * - `findActivityMemberById`: `findById` of `_id` and `market`, lean.
 * - `findActivityMemberByMyCashbackId`: the link-owner filter, lean.
 * - `findLivenessById`, `findMergeLinkById`, `findConversionOwnerMarketById`
 *   and `findClaimAttachMemberById` (#6466 Part 8): `findById(id, select)`,
 *   lean, as conversion ingest sent them.
 *
 * The lean rows are returned as the driver sent them. A projection is not
 * widened, and `_id` stays because `{ field: 1 }` keeps it.
 */
@Injectable()
export class MongoUserReadAdapter extends UserReadPort {
  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {
    super();
  }

  async existsById(id: string): Promise<boolean> {
    const found = await this.userModel.exists({
      _id: new Types.ObjectId(id),
    });
    return found != null;
  }

  async findMarketById(id: string): Promise<UserMarketRow | null> {
    const row = await this.userModel
      .findById(id)
      .select({ market: 1 })
      .maxTimeMS(USER_MARKET_READ_MAX_TIME_MS)
      .lean();
    return row as UserMarketRow | null;
  }

  async findEmailVerifiedById(
    id: string,
  ): Promise<UserEmailVerifiedRow | null> {
    const row = await this.userModel
      .findById(id)
      .select({ email_verified: 1 })
      .lean();
    return row as UserEmailVerifiedRow | null;
  }

  async findTermsAcceptanceById(
    id: string,
  ): Promise<UserTermsAcceptanceRow | null> {
    const row = await this.userModel
      .findById(id)
      .select(TERMS_ACCEPTANCE_SELECT)
      .lean();
    return row as UserTermsAcceptanceRow | null;
  }

  async findGoGoPassMemberById(
    id: string,
  ): Promise<UserGoGoPassMemberRow | null> {
    const row = await this.userModel
      .findById(new Types.ObjectId(id))
      .select(GOGOPASS_MEMBER_SELECT)
      .lean()
      .maxTimeMS(GOGOPASS_MEMBER_READ_MAX_TIME_MS)
      .exec();
    return row as UserGoGoPassMemberRow | null;
  }

  async findMyCashbackClaimSubjectById(
    id: string,
  ): Promise<UserMyCashbackClaimSubjectRow | null> {
    const doc = await this.userModel
      .findById(new Types.ObjectId(id))
      .select({
        market: 1,
        country: 1,
        disabled: 1,
        anonymized_at: 1,
        deletion_requested_at: 1,
      })
      .exec();
    if (!doc) return null;
    return plainClaimSubject(
      doc as unknown as UserMyCashbackClaimSubjectRow & Record<string, unknown>,
    );
  }

  async findMemberSummaryById(
    id: string,
  ): Promise<UserMemberSummaryRow | null> {
    const row = await this.userModel
      .findOne({ _id: id })
      .select(MEMBER_SUMMARY_SELECT)
      .lean()
      .exec();
    return row as UserMemberSummaryRow | null;
  }

  async findActivityMemberById(
    id: string,
  ): Promise<UserActivityMemberRow | null> {
    const row = await this.userModel
      .findById(new Types.ObjectId(id))
      .select(ACTIVITY_MEMBER_SELECT)
      .lean()
      .exec();
    return row as UserActivityMemberRow | null;
  }

  async findActivityMemberByMyCashbackId(
    id: string,
  ): Promise<UserActivityMemberRow | null> {
    const filter = buildMyCashbackLinkOwnerFilter(id);
    if (!filter) return null;
    const row = await this.userModel
      .findOne(filter)
      .select(ACTIVITY_MEMBER_SELECT)
      .lean()
      .exec();
    return row as UserActivityMemberRow | null;
  }

  async findAdminLookupMembers(
    query: AdminLookupMemberQuery,
    countrySet: AdminCountrySet,
  ): Promise<AdminLookupMemberRow[]> {
    return this.readList(
      mergeMemberMarketScope(
        mongoFilter({
          ...this.adminLookupMatch(query),
          anonymized_at: null,
        }),
        countrySet,
      ),
      ADMIN_LOOKUP_PROJECTION,
      {
        sort: { _id: -1 },
        limit: ADMIN_LOOKUP_READ_LIMIT,
        maxTimeMS: ADMIN_LIST_READ_MAX_TIME_MS,
      },
    );
  }

  async findMemberMarketsByIdsInScope(
    ownerIds: readonly string[],
    countrySet: AdminCountrySet,
  ): Promise<UserMarketRow[]> {
    if (ownerIds.length === 0) return [];
    return this.readList(
      mergeMemberMarketScope(
        mongoFilter({ _id: mongoIn(this.objectIds(ownerIds)) }),
        countrySet,
      ),
      MEMBER_MARKET_PROJECTION,
      {
        limit: ownerIds.length,
        maxTimeMS: ADMIN_LIST_READ_MAX_TIME_MS,
      },
    );
  }

  async findMembersForExactLookup(
    query: ExactMemberLookupQuery,
    countrySet: AdminCountrySet,
  ): Promise<ExactMemberLookupRow[]> {
    return this.readList(
      mergeMemberMarketScope(
        mongoFilter({
          ...this.exactLookupMatch(query),
          anonymized_at: null,
        }),
        countrySet,
      ),
      EXACT_LOOKUP_PROJECTION,
      {
        limit: EXACT_LOOKUP_READ_LIMIT,
        maxTimeMS: ADMIN_LIST_READ_MAX_TIME_MS,
      },
    );
  }

  async listMembersForUniversalSearch(
    clauses: readonly UniversalSearchMemberClause[],
    limit: number,
    countrySet: AdminCountrySet,
  ): Promise<UniversalSearchMemberRow[]> {
    if (clauses.length === 0) return [];
    return this.readList(
      mergeMarketScope(
        mongoFilter({
          $or: clauses.flatMap((clause) => this.universalBranch(clause)),
        }),
        countrySet,
      ),
      UNIVERSAL_SEARCH_PROJECTION,
      { limit, maxTimeMS: ADMIN_LIST_READ_MAX_TIME_MS },
    );
  }

  async findUniversalSearchMembersByIds(
    ids: readonly string[],
    limit: number,
    countrySet: AdminCountrySet,
  ): Promise<UniversalSearchMemberRow[]> {
    if (ids.length === 0) return [];
    return this.readList(
      mergeMarketScope(
        mongoFilter({ _id: mongoIn(this.objectIds(ids)) }),
        countrySet,
      ),
      UNIVERSAL_SEARCH_PROJECTION,
      { limit, maxTimeMS: ADMIN_LIST_READ_MAX_TIME_MS },
    );
  }

  async listMemberIdsBySearchAndMarket(
    search: MemberTextSearch,
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]> {
    const match =
      search.kind === 'none' ? {} : emailOrUsernameContains(search.text);
    const rows = await this.readList<{ _id: Types.ObjectId }>(
      mergeMarketScope(mongoFilter(match), countrySet),
      ID_ONLY_PROJECTION,
      { maxTimeMS: ADMIN_V2_SUMMARY_MAX_TIME_MS },
    );
    return rows.map((row) => row._id);
  }

  async filterMemberIdsInScope(
    holderIds: readonly string[],
    search: MemberTextSearch,
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]> {
    if (holderIds.length === 0) return [];
    const idClause = { _id: mongoIn(this.objectIds(holderIds)) };
    const match =
      search.kind === 'none'
        ? idClause
        : { ...emailOrUsernameContains(search.text), ...idClause };
    const rows = await this.readList<{ _id: Types.ObjectId }>(
      mergeMarketScope(mongoFilter(match), countrySet),
      ID_ONLY_PROJECTION,
      {},
    );
    return rows.map((row) => row._id);
  }

  async listMemberIdsByEmailSearch(
    text: string,
    limit: number,
  ): Promise<Types.ObjectId[]> {
    const rows = await this.readList<{ _id: Types.ObjectId }>(
      mongoFilter({ email: mongoCaseInsensitiveRegex(text) }),
      ID_ONLY_PROJECTION,
      { limit },
    );
    return rows.map((row) => row._id);
  }

  async listMemberIdsInMarketScope(
    countrySet: AdminCountrySet,
  ): Promise<Types.ObjectId[]> {
    const rows = await this.readList<{ _id: Types.ObjectId }>(
      mergeMarketScope(mongoFilter({}), countrySet),
      ID_ONLY_PROJECTION,
      {},
    );
    return rows.map((row) => row._id);
  }

  async findMembersByLinkedMyCashbackIds(
    accountIds: readonly string[],
  ): Promise<UserLinkedMyCashbackRow[]> {
    if (accountIds.length === 0) return [];
    return this.readList(
      mongoFilter({
        mycashback_linked_ids: mongoIn(this.objectIds(accountIds)),
        'mycashback_linked_ids.0': { $exists: true },
      }),
      LINKED_MYCASHBACK_PROJECTION,
      {},
    );
  }

  /**
   * #6466 Part 8, the no-click acceptance check of conversion ingest: the
   * six liveness fields, by `_id`, lean. The keys and their order are the
   * ingest's `NO_CLICK_MEMBER_PROJECTION`, so the command is the one it sent.
   */
  async findLivenessById(id: Types.ObjectId): Promise<UserLivenessRow | null> {
    const row = await this.userModel
      .findById(id, {
        _id: 1,
        disabled: 1,
        anonymized_at: 1,
        deletion_scheduled_for: 1,
        deletion_requested_at: 1,
        merged_into_user_id: 1,
      })
      .lean()
      .exec();
    return row as UserLivenessRow | null;
  }

  /**
   * #6466 Part 8, the merge-chain walks of conversion ingest: `_id` and the
   * merge pointer, by `_id`, lean. The pointer is answered as stored, so a
   * value that is not an id reaches the walk that refuses it.
   */
  async findMergeLinkById(
    id: Types.ObjectId,
  ): Promise<UserMergeLinkRow | null> {
    const row = await this.userModel
      .findById(id, { _id: 1, merged_into_user_id: 1 })
      .lean()
      .exec();
    return row as UserMergeLinkRow | null;
  }

  /**
   * #6466 Part 8, the market stamp of a conversion row (#1890): `market`, by
   * `_id`, lean, no time limit (the ingest set none).
   */
  async findConversionOwnerMarketById(
    id: Types.ObjectId | string,
  ): Promise<UserMarketRow | null> {
    const row = await this.userModel.findById(id, { market: 1 }).lean().exec();
    return row as UserMarketRow | null;
  }

  /**
   * #6466 Part 8, the member a claim attaches to: market, disabled and the
   * deletion request, by `_id` as the caller holds it (text), lean. Text
   * that is not an ObjectId fails the cast and throws, as it did before.
   */
  async findClaimAttachMemberById(
    id: string,
  ): Promise<UserClaimAttachMemberRow | null> {
    const row = await this.userModel
      .findById(id, { market: 1, disabled: 1, deletion_requested_at: 1 })
      .lean()
      .exec();
    return row as UserClaimAttachMemberRow | null;
  }

  /**
   * Lean list read. Sort, limit, and maxTimeMS are sent only when this
   * method's caller sent them, so a command recording does not gain a key
   * the old read omitted.
   */
  private async readList<T>(
    filter: Record<string, unknown>,
    projection: Record<string, 1>,
    options: {
      sort?: { _id: -1 };
      limit?: number;
      maxTimeMS?: number;
    },
  ): Promise<T[]> {
    const query = this.userModel.find(mongoFilter(filter)).select(projection);
    if (options.sort) query.sort(options.sort);
    if (options.limit !== undefined) query.limit(options.limit);
    if (options.maxTimeMS !== undefined) query.maxTimeMS(options.maxTimeMS);
    const rows = await query.lean().exec();
    return rows as T[];
  }

  private objectIds(ids: readonly string[]): Types.ObjectId[] {
    return ids.map((id) => new Types.ObjectId(id));
  }

  private adminLookupMatch(
    query: AdminLookupMemberQuery,
  ): Record<string, unknown> {
    switch (query.kind) {
      case 'id':
        return { _id: new Types.ObjectId(query.id) };
      case 'emailPrefix':
        return {
          $or: query.values.map((value) => ({ email: anchoredPrefix(value) })),
        };
      case 'phonePrefix':
        return {
          $or: query.forms.flatMap((form) => {
            const prefix = anchoredPrefix(form);
            return form.startsWith('+')
              ? [{ mobile: prefix }, { verified_phone_e164: prefix }]
              : [{ mobile: prefix }];
          }),
        };
      case 'usernameOrEmailPrefix':
        return {
          $or: [
            {
              username: {
                $regex: escapeRegexLiteral(query.username),
                $options: 'i',
              },
            },
            ...query.emailPrefixes.map((value) => ({
              email: anchoredPrefix(value),
            })),
          ],
        };
    }
  }

  private exactLookupMatch(
    query: ExactMemberLookupQuery,
  ): Record<string, unknown> {
    switch (query.kind) {
      case 'id':
        return { _id: new Types.ObjectId(query.id) };
      case 'email':
        return { email: { $in: [...query.values] } };
      case 'phone':
        return {
          $or: [
            { mobile: { $in: [...query.forms] } },
            { verified_phone_e164: { $in: [...query.forms] } },
          ],
        };
    }
  }

  private universalBranch(
    clause: UniversalSearchMemberClause,
  ): Record<string, unknown>[] {
    switch (clause.kind) {
      case 'id':
        return [{ _id: new Types.ObjectId(clause.id) }];
      case 'email':
        return [{ email: { $in: [...clause.values] } }];
      case 'phone': {
        const branches: Record<string, unknown>[] = [];
        if (clause.mobiles.length > 0) {
          branches.push({ mobile: { $in: [...clause.mobiles] } });
        }
        if (clause.verifiedE164.length > 0) {
          branches.push({
            verified_phone_e164: { $in: [...clause.verifiedE164] },
          });
        }
        return branches;
      }
    }
  }
}

/** The User read port, on MongoDB, for a module's providers. */
export const USER_READ_PORT_PROVIDER: Provider = {
  provide: UserReadPort,
  useClass: MongoUserReadAdapter,
};
