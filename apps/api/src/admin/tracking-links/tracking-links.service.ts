import { Injectable } from '@nestjs/common';
import { requireObjectIdHex } from 'src/common/mongo-query';
import { UserReadPort } from 'src/user/user-read.port';
import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  TrackingLinksPort,
  type TrackingLinkCriteria,
  type TrackingLinkRow,
} from './tracking-links.port';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Caps the email lookup so a one-letter search cannot expand to every user. */
const MAX_EMAIL_MATCHES = 500;

type LinkRow = TrackingLinkRow;

export type TrackingLinkListRow = {
  _id: unknown;
  user_id: string;
  email: string;
  source: string;
  offer_id: number | null;
  offer_name: string;
  deeplink: string;
  clicks: number;
  last_click_at: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
};

/**
 * Admin read view over the `deeplinks` collection: every tracking link a
 * member was issued (Involve, Optimise, AccessTrade) plus the Involve Xtra
 * click rows. Replaces the sample rows the admin page used to show (#2882).
 */
@Injectable()
export class TrackingLinksService {
  constructor(
    // #6402 Part 31: the links and the offer names are read only through the
    // port; the service builds no store filter.
    private readonly port: TrackingLinksPort,
    private readonly users: UserReadPort,
  ) {}

  async list(
    query: { page?: string; limit?: string; search?: string; userId?: string },
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    if (isEmptyCountryAssignment(access.countrySet)) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }

    const memberId = query.userId
      ? requireObjectIdHex(query.userId, 'user id')
      : null;

    let search: TrackingLinkCriteria['search'] = null;
    const text = query.search?.trim();
    if (text) {
      const searchMemberId = OBJECT_ID_HEX.test(text)
        ? text.toLowerCase()
        : null;
      const emailMemberIds = (
        await this.users.listMemberIdsByEmailSearch(text, MAX_EMAIL_MATCHES)
      ).map((id) => String(id));
      search = {
        source: text.toLowerCase(),
        memberId: searchMemberId,
        emailMemberIds,
      };
    }

    const scopeMemberIds = isHqCountrySet(access.countrySet)
      ? null
      : (await this.users.listMemberIdsInMarketScope(access.countrySet)).map(
          (id) => String(id),
        );

    const criteria: TrackingLinkCriteria = { memberId, search, scopeMemberIds };
    const [rows, total] = await Promise.all([
      this.port.listLinks(criteria, page, limit),
      this.port.countLinks(criteria),
    ]);

    const offerNames = await this.offerNames(rows);
    return {
      data: rows.map((row) => toListRow(row, offerNames)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  private async offerNames(rows: LinkRow[]): Promise<Map<number, string>> {
    const ids = [
      ...new Set(
        rows
          .map((r) => r.offer_id)
          .filter((id): id is number => typeof id === 'number'),
      ),
    ];
    if (!ids.length) return new Map();
    const offers = await this.port.offerNames(ids);
    return new Map(offers.map((o) => [o.offer_id, o.offer_name ?? '']));
  }
}

function toListRow(
  row: LinkRow,
  offerNames: Map<number, string>,
): TrackingLinkListRow {
  const user =
    row.user_id && typeof row.user_id === 'object' && 'email' in row.user_id
      ? (row.user_id as { _id?: unknown; email?: string })
      : null;
  const clicks = Array.isArray(row.click_date) ? row.click_date : [];
  return {
    _id: row._id,
    user_id: String(user ? (user._id ?? '') : (row.user_id ?? '')),
    email: user?.email ?? '',
    source: row.source ?? 'involve',
    offer_id: row.offer_id ?? null,
    offer_name:
      typeof row.offer_id === 'number'
        ? (offerNames.get(row.offer_id) ?? '')
        : '',
    deeplink: row.deeplink ?? '',
    clicks: clicks.length,
    last_click_at: clicks.length ? clicks[clicks.length - 1] : null,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}
