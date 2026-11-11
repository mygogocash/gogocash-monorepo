import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';
import {
  mongoCaseInsensitiveRegex,
  mongoFilter,
  requireObjectId,
} from 'src/common/mongo-query';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Caps the email lookup so a one-letter search cannot expand to every user. */
const MAX_EMAIL_MATCHES = 500;

type LinkRow = {
  _id: unknown;
  user_id?: { _id?: unknown; email?: string } | unknown;
  offer_id?: number;
  deeplink?: string;
  source?: string;
  click_date?: Date[];
  createdAt?: Date;
  updatedAt?: Date;
};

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
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @InjectModel(User.name)
    private readonly userModel: Model<User>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<Offer>,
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

    const and: Record<string, unknown>[] = [];
    if (query.userId) {
      and.push({ user_id: requireObjectId(query.userId, 'user id') });
    }

    const search = query.search?.trim();
    if (search) {
      const or: Record<string, unknown>[] = [{ source: search.toLowerCase() }];
      if (OBJECT_ID_HEX.test(search)) {
        or.push({ user_id: new Types.ObjectId(search) });
      }
      const byEmail = await this.userIds(
        { email: mongoCaseInsensitiveRegex(search) },
        MAX_EMAIL_MATCHES,
      );
      if (byEmail.length)
        or.push({ user_id: mongoose.trusted({ $in: byEmail }) });
      and.push({ $or: or });
    }

    if (!isHqCountrySet(access.countrySet)) {
      and.push({
        user_id: mongoose.trusted({
          $in: await this.userIds(mergeMarketScope({}, access.countrySet)),
        }),
      });
    }

    const filter = and.length ? { $and: and } : {};
    const [rows, total] = await Promise.all([
      this.deeplinkModel
        .find(mongoFilter(filter))
        .populate('user_id', 'email')
        .sort({ updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec() as Promise<LinkRow[]>,
      this.deeplinkModel.countDocuments(mongoFilter(filter)).exec(),
    ]);

    const offerNames = await this.offerNames(rows);
    return {
      data: rows.map((row) => toListRow(row, offerNames)),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  private async userIds(
    match: Record<string, unknown>,
    cap?: number,
  ): Promise<Types.ObjectId[]> {
    let find = this.userModel.find(mongoFilter(match)).select('_id');
    if (cap) find = find.limit(cap);
    const users = (await find.lean().exec()) as { _id: unknown }[];
    return users.map((u) => new Types.ObjectId(String(u._id)));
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
    const offers = (await this.offerModel
      .find(mongoFilter({ offer_id: mongoose.trusted({ $in: ids }) }))
      .select('offer_id offer_name')
      .lean()
      .exec()) as { offer_id: number; offer_name?: string }[];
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
