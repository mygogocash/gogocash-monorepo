import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  adminV2MemberName,
  type AdminV2MemberLookupHit,
  type AdminV2MemberLookupMatch,
  type AdminV2MemberLookupResponse,
} from '@gogocash/contracts';

import { mongoFilter, mongoIn } from 'src/common/mongo-query';
import {
  normalizeThaiPhone,
  storedPhoneVariants,
} from 'src/user/mycashback-claim';
import { User } from 'src/user/schemas/user.schema';
import {
  isEmptyCountryAssignment,
  mergeMemberMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** What a typed phone number may carry besides digits: spaces, dashes, brackets. */
const PHONE_PUNCTUATION = /[\s\-()]/g;
/** A phone number once those are gone: an optional + and 8 to 15 digits. */
const PHONE_DIGITS = /^\+?\d{8,15}$/;
/** Two rows tell one member from more than one. */
const MATCH_LIMIT = 2;
/** A slow plan fails instead of holding the pool, as in the universal search. */
const READ_MAX_TIME_MS = 3_000;

/** The fields the answer shows. No email, phone or market leaves Mongo. */
const MEMBER_PROJECTION = {
  _id: 1,
  username: 1,
  disabled: 1,
  wallet_frozen: 1,
  wallet_frozen_at: 1,
} as const;

type MemberRow = {
  _id: unknown;
  username?: unknown;
  disabled?: unknown;
  wallet_frozen?: unknown;
  wallet_frozen_at?: unknown;
};

type LookupMatch = {
  kind: AdminV2MemberLookupMatch;
  filter: Record<string, unknown>;
};

/** The answer, plus the ids of the accounts that matched, for the access log only. */
export type MemberLookupResult = {
  response: AdminV2MemberLookupResponse;
  matchedIds: string[];
};

/**
 * #4363 (BE-05): one member by an exact member ID, email or phone number, for
 * the v2 pages that act on a member. Read-only.
 *
 * Exact values on indexed fields only (docs/mongo-index-baseline.md: `_id`,
 * `email_1`, `mobile_1`, `uniq_user_verified_phone_e164`); the search never
 * becomes a pattern.
 * - 24 hex characters: the member ID, case ignored.
 * - Text with "@": the email as typed, or in lower case. Registration keeps
 *   an email as typed and later writers store it in lower case, so this is
 *   the index-friendly form of "case ignored" (as #810 and #3132 do).
 * - Anything else: a phone number with spaces, dashes and brackets removed,
 *   against `mobile` and `verified_phone_e164`. A Thai mobile number is also
 *   tried in its other stored form (+66 or 0), as phone sign-in reads it, so
 *   a number two accounts hold in two forms is ambiguous, not a wrong member.
 *
 * An erased (anonymized) account is never found: the purge removes its email
 * and phone, and its ID alone must not bring it back into a page that acts on
 * members. A country admin finds members in their own markets only
 * (`mergeMemberMarketScope`: a missing market is not Thailand), and an
 * assignment with no country finds nothing.
 */
@Injectable()
export class MemberLookupService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
  ) {}

  async lookup(q: string, access: AdminGeoAccess): Promise<MemberLookupResult> {
    const match = lookupMatch(q);
    if (!match || isEmptyCountryAssignment(access.countrySet)) {
      return { response: { member: null, ambiguous: false }, matchedIds: [] };
    }
    const rows = (await this.userModel
      .find(
        mergeMemberMarketScope(
          mongoFilter({ ...match.filter, anonymized_at: null }),
          access.countrySet,
        ),
      )
      .select(MEMBER_PROJECTION)
      .limit(MATCH_LIMIT)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as MemberRow[];
    const matchedIds = rows.map((row) => String(row._id));
    if (rows.length > 1) {
      return { response: { member: null, ambiguous: true }, matchedIds };
    }
    const [row] = rows;
    return {
      response: {
        member: row ? toHit(row, match.kind) : null,
        ambiguous: false,
      },
      matchedIds,
    };
  }
}

/** The field the search names and its exact values; null when it names none. */
function lookupMatch(q: string): LookupMatch | null {
  if (OBJECT_ID_HEX.test(q)) {
    return { kind: 'user_id', filter: { _id: new Types.ObjectId(q) } };
  }
  if (q.includes('@')) {
    return {
      kind: 'email',
      filter: { email: mongoIn(unique([q, q.toLowerCase()])) },
    };
  }
  const phone = q.replace(PHONE_PUNCTUATION, '');
  if (!PHONE_DIGITS.test(phone)) return null;
  const e164 = normalizeThaiPhone(phone);
  const forms = unique([phone, ...(e164 ? storedPhoneVariants(e164) : [])]);
  return {
    kind: 'phone',
    filter: {
      $or: [
        { mobile: mongoIn(forms) },
        { verified_phone_e164: mongoIn(forms) },
      ],
    },
  };
}

function toHit(
  row: MemberRow,
  matchedBy: AdminV2MemberLookupMatch,
): AdminV2MemberLookupHit {
  const walletFrozen = row.wallet_frozen === true;
  return {
    userId: String(row._id),
    name: adminV2MemberName(row.username),
    status: row.disabled === true ? 'disabled' : 'active',
    walletFrozen,
    // An unfreeze keeps the old date (WalletsService), so it shows only while frozen.
    walletFrozenAt: walletFrozen ? isoOrNull(row.wallet_frozen_at) : null,
    matchedBy,
  };
}

function isoOrNull(value: unknown): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
