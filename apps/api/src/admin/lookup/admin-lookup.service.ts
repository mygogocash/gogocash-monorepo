import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_LOOKUP_PAGE_SIZE,
  ADMIN_V2_LOOKUP_QUERY_PATTERN,
  adminV2MemberName,
  type AdminV2LookupMember,
  type AdminV2LookupMemberMatch,
  type AdminV2LookupRecord,
  type AdminV2LookupRecordMatch,
  type AdminV2LookupResponse,
} from '@gogocash/contracts';

import { canonicalConversionStatus } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  mongoFilter,
  mongoIn,
  mongoNumberOrTextIn,
} from 'src/common/mongo-query';
import {
  TRACKED_ORDER_PROJECTION,
  normalizeClaimOrderNumber,
} from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import { resolveMerchantOrderIdentity } from 'src/quest-task-engine/merchant-order-claim';
import { maskTail } from 'src/user/mycashback-backfill-claims';
import { User } from 'src/user/schemas/user.schema';
import {
  CONVERSION_ORDER_NUMBER_KEYS_FIELD,
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  mergeMemberMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  maskSearchEmail,
  maskSearchUsername,
} from '../universal-search/universal-search.service';

/** One more than a page, so a full page knows whether there were more. */
const READ_LIMIT = ADMIN_V2_LOOKUP_PAGE_SIZE + 1;
/** A slow plan fails instead of holding the pool, as in the universal search. */
const READ_MAX_TIME_MS = 3_000;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** A partner record ID: digits with no leading zero, so "081" is never record 81. */
const RECORD_ID_DIGITS = /^[1-9]\d{0,15}$/;
/** A typed phone: an optional +, then digits with spaces, dashes or brackets. */
const PHONE_SHAPE = /^\+?[\d\s\-()]+$/;
const PHONE_PUNCTUATION = /[\s\-()]/g;
/** Fewer digits than this reads as a name or an ID, not a phone number. */
const PHONE_MIN_DIGITS = 3;

const MEMBER_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  mobile: 1,
  verified_phone_e164: 1,
  market: 1,
  disabled: 1,
} as const;

/** What the order-number reader needs, plus scope and the member. */
const CONVERSION_PROJECTION = `${TRACKED_ORDER_PROJECTION} user_id market`;

const PAYOUT_PROJECTION = {
  _id: 1,
  user_id: 1,
  status: 1,
  market: 1,
  createdAt: 1,
} as const;

const CLAIM_PROJECTION = {
  _id: 1,
  user_id: 1,
  order_id: 1,
  orderId: 1,
  status: 1,
  createdAt: 1,
  'offer_snapshot.name': 1,
} as const;

type Row = Record<string, unknown>;

type MemberSearch = {
  /** The match every row gets, or `name_or_email` to tell them apart per row. */
  kind: AdminV2LookupMemberMatch | 'name_or_email';
  filter: Row;
};

type FoundRecord = {
  record: AdminV2LookupRecord;
  key: string;
};

const NOTHING: AdminV2LookupResponse = {
  members: [],
  membersMore: false,
  records: [],
  recordsMore: false,
  orderNumbersUnavailable: false,
};

/**
 * #5796 slice 2: the command palette's lookup. Members by name, username,
 * email or phone, and records by order number or ID, at most
 * `ADMIN_V2_LOOKUP_PAGE_SIZE` of each. Read-only.
 *
 * Members (newest account first). Each query shape reads one branch:
 * - 24 hex characters: the member ID (`_id`).
 * - Text with "@": emails that start with it, as typed or in lower case.
 *   Anchored and case-kept, so Mongo reads a range of `email_1`.
 * - A phone shape with 3 or more digits: `mobile` and `verified_phone_e164`
 *   that start with it once spaces, dashes and brackets are gone, a Thai
 *   number also in its other stored form (0 or +66). Anchored, so a range of
 *   `mobile_1` and `uniq_user_verified_phone_e164`.
 * - Anything else: usernames that hold it, case ignored, or emails that
 *   start with it. `username` has no index, so this branch reads the
 *   members collection (about 800 accounts when last attested) the way the
 *   Members list search does, held to 11 rows and `maxTimeMS`; a timeout
 *   fails the lookup, it never answers empty.
 * An erased account is never found, and its email and phone never leave
 * Mongo unmasked.
 *
 * Records (exact IDs first, then order numbers newest first):
 * - Digits with no leading zero: the partner record with that ID
 *   (`conversion_id_1`).
 * - An order-number shape: partner records whose stored order-number keys
 *   hold it, pinned to its index by hint. Until that index is built here
 *   the hint fails, nothing is scanned, and the answer says
 *   `orderNumbersUnavailable`.
 * - 24 hex characters: the payout and the claim with that ID (`_id`).
 *
 * Country scope: partner records carry a market and are read through
 * `mergeMarketScope` (a missing market reads as the home market). Members
 * do not. The member hub refuses a member with no market, so member search
 * uses `mergeMemberMarketScope` and never folds null. A payout is scoped by
 * its owner's current market, not the market stored on the payout. A claim
 * carries none, so a country admin sees it only when that member is in
 * their markets under the same member rule. An assignment with no country
 * reads nothing.
 */
@Injectable()
export class AdminLookupService {
  private readonly logger = new Logger(AdminLookupService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
  ) {}

  async lookup(
    rawQuery: unknown,
    access: AdminGeoAccess,
  ): Promise<AdminV2LookupResponse> {
    const q = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    // The DTO refuses these first; a direct caller gets the same answer.
    if (!ADMIN_V2_LOOKUP_QUERY_PATTERN.test(q)) {
      throw new BadRequestException(ADMIN_V2_LOOKUP_INVALID_MESSAGE);
    }
    if (isEmptyCountryAssignment(access.countrySet)) return { ...NOTHING };

    const [memberRows, byId, byOrderNumber] = await Promise.all([
      this.findMembers(q, access),
      this.findRecordsById(q, access),
      this.findPartnerRecordsByOrderNumber(q, access),
    ]);

    const records: AdminV2LookupRecord[] = [];
    const seen = new Set<string>();
    for (const found of [...byId, ...(byOrderNumber ?? [])]) {
      if (seen.has(found.key)) continue;
      seen.add(found.key);
      records.push(found.record);
    }
    return {
      members: memberRows.slice(0, ADMIN_V2_LOOKUP_PAGE_SIZE),
      membersMore: memberRows.length > ADMIN_V2_LOOKUP_PAGE_SIZE,
      records: records.slice(0, ADMIN_V2_LOOKUP_PAGE_SIZE),
      recordsMore: records.length > ADMIN_V2_LOOKUP_PAGE_SIZE,
      orderNumbersUnavailable: byOrderNumber === null,
    };
  }

  private async findMembers(
    q: string,
    access: AdminGeoAccess,
  ): Promise<AdminV2LookupMember[]> {
    const search = memberSearch(q);
    const rows = (await this.userModel
      .find(
        mergeMemberMarketScope(
          mongoFilter({ ...search.filter, anonymized_at: null }),
          access.countrySet,
        ),
      )
      .select(MEMBER_PROJECTION)
      .sort({ _id: -1 })
      .limit(READ_LIMIT)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Row[];
    return rows.map((row) =>
      toMember(
        row,
        search.kind === 'name_or_email' ? nameOrEmail(row, q) : search.kind,
      ),
    );
  }

  /** The partner record, payout and claim a query names by ID. */
  private async findRecordsById(
    q: string,
    access: AdminGeoAccess,
  ): Promise<FoundRecord[]> {
    if (RECORD_ID_DIGITS.test(q) && Number.isSafeInteger(Number(q))) {
      const rows = await this.readConversions(
        { conversion_id: mongoNumberOrTextIn(q) },
        access,
      );
      return rows.map((row) => toPartnerRecord(row, 'record_id'));
    }
    if (!OBJECT_ID_HEX.test(q)) return [];
    const id = new Types.ObjectId(q);
    const [payouts, claims] = await Promise.all([
      this.withdrawModel
        .find(mongoFilter({ _id: id }))
        .select(PAYOUT_PROJECTION)
        .limit(1)
        .maxTimeMS(READ_MAX_TIME_MS)
        .lean()
        .exec() as unknown as Promise<Row[]>,
      this.claimModel
        .find(mongoFilter({ _id: id }))
        .select(CLAIM_PROJECTION)
        .limit(1)
        .maxTimeMS(READ_MAX_TIME_MS)
        .lean()
        .exec() as unknown as Promise<Row[]>,
    ]);
    const [scopedPayouts, scopedClaims] = await Promise.all([
      this.payoutsInScope(payouts, access),
      this.claimsInScope(claims, access),
    ]);
    return [...scopedPayouts, ...scopedClaims];
  }

  /**
   * A payout's stored market is the market at request time. Authorization
   * follows the owner's current market, the same rule as the member hub.
   * Head office still sees a payout whose owner is gone or has no market.
   * The row keeps the stored market as its label.
   */
  private async payoutsInScope(
    payouts: Row[],
    access: AdminGeoAccess,
  ): Promise<FoundRecord[]> {
    if (payouts.length === 0) return [];
    const owners = await this.ownersInMemberScope(ownerIdsOf(payouts), access);
    const hq = isHqCountrySet(access.countrySet);
    return payouts.flatMap((row) => {
      const ownerId = hexId(row.user_id);
      if (!hq && !(ownerId && owners.has(ownerId))) return [];
      return [toPayout(row)];
    });
  }

  /**
   * A claim has no market of its own: it shows its member's, and a country
   * admin sees it only when that member is in their markets. Head office
   * also sees a claim whose member is gone.
   */
  private async claimsInScope(
    claims: Row[],
    access: AdminGeoAccess,
  ): Promise<FoundRecord[]> {
    if (claims.length === 0) return [];
    const marketOf = await this.ownersInMemberScope(ownerIdsOf(claims), access);
    const hq = isHqCountrySet(access.countrySet);
    return claims.flatMap((row) => {
      const ownerId = hexId(row.user_id);
      const inScope = ownerId ? marketOf.has(ownerId) : false;
      if (!hq && !inScope) return [];
      return [toClaim(row, ownerId ? (marketOf.get(ownerId) ?? null) : null)];
    });
  }

  /** Owners a country admin may open. Head office loads them with no market clause. */
  private async ownersInMemberScope(
    ownerIds: string[],
    access: AdminGeoAccess,
  ): Promise<Map<string, string | null>> {
    if (ownerIds.length === 0) return new Map();
    const owners = (await this.userModel
      .find(
        mergeMemberMarketScope(
          mongoFilter({
            _id: mongoIn(ownerIds.map((id) => new Types.ObjectId(id))),
          }),
          access.countrySet,
        ),
      )
      .select({ _id: 1, market: 1 })
      .limit(ownerIds.length)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Row[];
    return new Map(
      owners.flatMap((row) => {
        const id = hexId(row._id);
        return id ? [[id, text(row.market)] as [string, string | null]] : [];
      }),
    );
  }

  /**
   * Partner records whose stored order-number keys hold the query, pinned to
   * their index by hint as the universal search reads them. Null when the
   * read fails (the index is not built here, or it timed out), so the answer
   * says order numbers could not be read instead of showing none.
   */
  private async findPartnerRecordsByOrderNumber(
    q: string,
    access: AdminGeoAccess,
  ): Promise<FoundRecord[] | null> {
    const key = normalizeClaimOrderNumber(q);
    if (!key) return [];
    try {
      const rows = (await this.conversionModel
        .find(
          mergeMarketScope(
            mongoFilter({ [CONVERSION_ORDER_NUMBER_KEYS_FIELD]: key }),
            access.countrySet,
          ),
        )
        .select(CONVERSION_PROJECTION)
        .sort({ datetime_conversion: -1 })
        .limit(READ_LIMIT)
        .maxTimeMS(READ_MAX_TIME_MS)
        .hint(CONVERSION_ORDER_NUMBER_KEYS_INDEX)
        .lean()
        .exec()) as unknown as Row[];
      return rows.map((row) => toPartnerRecord(row, 'order_number'));
    } catch (error) {
      this.logger.warn(
        `admin lookup: order number read failed (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
      return null;
    }
  }

  private async readConversions(
    filter: Row,
    access: AdminGeoAccess,
  ): Promise<Row[]> {
    return (await this.conversionModel
      .find(mergeMarketScope(mongoFilter(filter), access.countrySet))
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(READ_LIMIT)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Row[];
  }
}

/** The member branch a query reads, and its filter. */
function memberSearch(q: string): MemberSearch {
  if (OBJECT_ID_HEX.test(q)) {
    return { kind: 'user_id', filter: { _id: new Types.ObjectId(q) } };
  }
  if (q.includes('@')) {
    return { kind: 'email', filter: { $or: emailStartsWith(q) } };
  }
  const compact = q.replace(PHONE_PUNCTUATION, '');
  const digits = compact.replace(/\D/g, '').length;
  if (PHONE_SHAPE.test(q) && digits >= PHONE_MIN_DIGITS) {
    return { kind: 'phone', filter: { $or: phoneStartsWith(compact) } };
  }
  return {
    kind: 'name_or_email',
    filter: {
      $or: [
        { username: { $regex: escapeRegexLiteral(q), $options: 'i' } },
        ...emailStartsWith(q),
      ],
    },
  };
}

/**
 * Emails that start with the text as typed or in lower case. Registration
 * keeps an email as typed and later writers store it in lower case; an
 * anchored, case-kept pattern is a range read of `email_1`.
 */
function emailStartsWith(q: string): Row[] {
  return uniqueStrings([q, q.toLowerCase()]).map((form) => ({
    email: { $regex: `^${escapeRegexLiteral(form)}` },
  }));
}

/**
 * Stored phone numbers that start with the typed digits. A Thai number is
 * stored as 0… or +66…, so a start in one form is also tried in the other.
 * `verified_phone_e164` holds only the + form.
 */
function phoneStartsWith(compact: string): Row[] {
  const forms = [compact];
  if (/^0\d/.test(compact)) forms.push(`+66${compact.slice(1)}`);
  if (compact.startsWith('+66')) forms.push(`0${compact.slice(3)}`);
  return uniqueStrings(forms).flatMap((form) => {
    const prefix = { $regex: `^${escapeRegexLiteral(form)}` };
    return form.startsWith('+')
      ? [{ mobile: prefix }, { verified_phone_e164: prefix }]
      : [{ mobile: prefix }];
  });
}

/** A name search also tries the email: say which one this row matched. */
function nameOrEmail(row: Row, q: string): AdminV2LookupMemberMatch {
  const username = typeof row.username === 'string' ? row.username : '';
  return username.toLowerCase().includes(q.toLowerCase()) ? 'name' : 'email';
}

function toMember(
  row: Row,
  matchedBy: AdminV2LookupMemberMatch,
): AdminV2LookupMember {
  const email = text(row.email);
  const phone = text(row.mobile) ?? text(row.verified_phone_e164);
  return {
    userId: hexId(row._id) ?? '',
    name: adminV2MemberName(maskSearchUsername(row.username, row.email)),
    maskedEmail: email && email.includes('@') ? maskSearchEmail(email) : null,
    maskedPhone: phone ? maskTail(phone) : null,
    market: text(row.market),
    status: row.disabled === true ? 'disabled' : 'active',
    matchedBy,
  };
}

function toPartnerRecord(
  row: Row,
  matchedBy: AdminV2LookupRecordMatch,
): FoundRecord {
  const id = String(row.conversion_id ?? '');
  return {
    key: `partner_record:${id}`,
    record: {
      kind: 'partner_record',
      id,
      userId: hexId(row.user_id),
      orderNumber: resolveMerchantOrderIdentity(row)?.normalizedOrderId ?? null,
      shopName: text(row.offer_name),
      status: canonicalConversionStatus(row.conversion_status) || null,
      market: text(row.market),
      occurredAt: isoDate(row.datetime_conversion),
      matchedBy,
    },
  };
}

function toPayout(row: Row): FoundRecord {
  const id = hexId(row._id) ?? '';
  return {
    key: `payout:${id}`,
    record: {
      kind: 'payout',
      id,
      userId: hexId(row.user_id),
      orderNumber: null,
      shopName: null,
      status: text(row.status),
      market: text(row.market),
      occurredAt: isoDate(row.createdAt),
      matchedBy: 'record_id',
    },
  };
}

function toClaim(row: Row, market: string | null): FoundRecord {
  const id = hexId(row._id) ?? '';
  const snapshot = row.offer_snapshot as { name?: unknown } | undefined;
  return {
    key: `claim:${id}`,
    record: {
      kind: 'claim',
      id,
      userId: hexId(row.user_id),
      orderNumber: text(row.order_id) ?? text(row.orderId),
      shopName: text(snapshot?.name),
      status: text(row.status),
      market,
      occurredAt: isoDate(row.createdAt),
      matchedBy: 'record_id',
    },
  };
}

function ownerIdsOf(rows: Row[]): string[] {
  return uniqueStrings(
    rows.flatMap((row) => {
      const id = hexId(row.user_id);
      return id ? [id] : [];
    }),
  );
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function hexId(value: unknown): string | null {
  if (typeof value === 'string') {
    return OBJECT_ID_HEX.test(value) ? value.toLowerCase() : null;
  }
  if (value instanceof Types.ObjectId) return value.toHexString();
  return null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isoDate(value: unknown): string | null {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}
