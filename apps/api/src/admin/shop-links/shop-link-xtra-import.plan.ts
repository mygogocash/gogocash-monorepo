import { createHash } from 'crypto';
import type { Types } from 'mongoose';

import { isCashbackAllowedOffer } from 'src/offer/cashback-allowed';

import { programmeState } from '../brand-pages/brand-page.util';
import {
  parseShopUrl,
  programmeCoversShop,
  validateXtraWindow,
  type ProgrammeForShop,
} from './shop-link.rules';

/**
 * #2835 — the Xtra import plan: which Commissions Xtra shops (`involve_shops`)
 * become shop links, which imported shop links change, and which rows are
 * skipped, with the reason for each.
 *
 * Pure, so the preview and the apply build the same plan from the same data,
 * and `plan_hash` can prove the admin approved exactly what is written.
 *
 * Rules:
 * - A shop link an admin added by hand (`source: 'admin'`) is never touched.
 * - An imported shop link an admin has since edited (`admin_edited_at` set) is
 *   never touched either.
 * - Every imported row passes the same checks as an admin save: the shop's own
 *   page on the marketplace site for the country, and a programme that covers
 *   the country and lists the site in its reviewed merchant domains. The
 *   programme must also be live, because an import writes many rows at once
 *   and nobody reviews each programme choice.
 * - New shop links start off; the import never writes `enabled`.
 * - Idempotent: an imported row matching the feed is `unchanged`, so a second
 *   import creates nothing.
 */

/** The Xtra shop fields the import reads. */
export type XtraShopSource = {
  shopId: number;
  shopName: string;
  shopLink: string;
  shopImage?: string | null;
  cashbackRate: number;
  periodStart?: Date | null;
  periodEnd?: Date | null;
  offerId?: Types.ObjectId | null;
};

/** The stored shop link fields the import reads. */
export type ExistingShopLink = {
  _id: Types.ObjectId;
  source: string;
  involve_shop_id?: number | null;
  shop_key?: string;
  shop_name: string;
  shop_url: string;
  offer_id: Types.ObjectId;
  cashback_rate: number;
  logo_url?: string | null;
  xtra_valid_from?: Date | null;
  xtra_valid_until?: Date | null;
  admin_edited_at?: Date | null;
};

export type XtraImportProgramme = ProgrammeForShop & {
  _id: Types.ObjectId;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
};

const XTRA_IMPORT_SKIP_REASONS = [
  'unchanged',
  'admin_added',
  'admin_edited',
  'duplicate_shop',
  'invalid_link',
  'no_programme',
  'programme_not_live',
  'programme_does_not_cover',
  'invalid_rate',
  'invalid_xtra_dates',
  'xtra_expired',
] as const;
export type XtraImportSkipReason = (typeof XTRA_IMPORT_SKIP_REASONS)[number];

/** The fields the import owns on a shop link. */
export type XtraImportFields = {
  shop_name: string;
  shop_url: string;
  shop_key: string;
  offer_id: Types.ObjectId;
  cashback_rate: number;
  logo_url: string | null;
  xtra_valid_from: Date | null;
  xtra_valid_until: Date | null;
};

const XTRA_IMPORT_FIELDS = [
  'shop_name',
  'shop_url',
  'shop_key',
  'offer_id',
  'cashback_rate',
  'logo_url',
  'xtra_valid_from',
  'xtra_valid_until',
] as const satisfies ReadonlyArray<keyof XtraImportFields>;

export type XtraImportCreate = XtraImportFields & { involve_shop_id: number };

export type XtraImportUpdate = {
  id: Types.ObjectId;
  involve_shop_id: number;
  shop_name: string;
  /** Only the fields that change. */
  set: Partial<XtraImportFields>;
  fields: Array<keyof XtraImportFields>;
};

export type XtraImportSkip = {
  involve_shop_id: number;
  shop_name: string;
  reason: XtraImportSkipReason;
  detail: string;
};

export type XtraImportPlan = {
  country: string;
  create: XtraImportCreate[];
  update: XtraImportUpdate[];
  skip: XtraImportSkip[];
  plan_hash: string;
};

function isSameDate(a?: Date | null, b?: Date | null): boolean {
  if (!a || !b) return !a && !b;
  return a.getTime() === b.getTime();
}

function isSame(
  field: keyof XtraImportFields,
  current: ExistingShopLink,
  next: XtraImportFields,
): boolean {
  switch (field) {
    case 'offer_id':
      return String(current.offer_id) === String(next.offer_id);
    case 'xtra_valid_from':
    case 'xtra_valid_until':
      return isSameDate(current[field], next[field]);
    case 'logo_url':
      return (current.logo_url ?? null) === next.logo_url;
    default:
      return current[field] === next[field];
  }
}

/** Xtra stores a fraction (0.015); shop links store the percent shown (1.5). */
function toPercent(fraction: number): number | null {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return null;
  const percent = Math.round(fraction * 100 * 100) / 100;
  return percent >= 0 && percent <= 100 ? percent : null;
}

/** Same bar as an admin save: https, no credentials; anything else is dropped. */
function logoOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function hashPlan(plan: Omit<XtraImportPlan, 'plan_hash'>): string {
  const payload = {
    country: plan.country,
    create: plan.create.map((row) => ({
      ...row,
      offer_id: String(row.offer_id),
      xtra_valid_from: row.xtra_valid_from?.toISOString() ?? null,
      xtra_valid_until: row.xtra_valid_until?.toISOString() ?? null,
    })),
    update: plan.update.map((row) => ({
      id: String(row.id),
      set: Object.fromEntries(
        Object.entries(row.set).map(([key, value]) => [
          key,
          value instanceof Date ? value.toISOString() : String(value ?? ''),
        ]),
      ),
    })),
    skip: plan.skip.map((row) => [row.involve_shop_id, row.reason]),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export function planXtraImport(input: {
  country: string;
  sources: readonly XtraShopSource[];
  existing: readonly ExistingShopLink[];
  programmes: ReadonlyMap<string, XtraImportProgramme>;
  now: Date;
}): XtraImportPlan {
  const { country, now } = input;
  const byShopId = new Map<number, ExistingShopLink>();
  const byKey = new Map<string, ExistingShopLink>();
  for (const row of input.existing) {
    if (
      row.source === 'involve_xtra' &&
      typeof row.involve_shop_id === 'number'
    ) {
      byShopId.set(row.involve_shop_id, row);
    }
    if (row.shop_key) byKey.set(row.shop_key, row);
  }

  const create: XtraImportCreate[] = [];
  const update: XtraImportUpdate[] = [];
  const skip: XtraImportSkip[] = [];
  /** Keys this plan will hold after it runs, so two feed rows cannot share one. */
  const claimed = new Map<string, number>();

  const sources = [...input.sources].sort((a, b) => a.shopId - b.shopId);
  for (const source of sources) {
    const shop_name = String(source.shopName ?? '').trim();
    const skipAs = (reason: XtraImportSkipReason, detail: string) =>
      skip.push({ involve_shop_id: source.shopId, shop_name, reason, detail });

    const current = byShopId.get(source.shopId);
    if (current?.admin_edited_at) {
      skipAs(
        'admin_edited',
        'An admin edited this shop after it was imported.',
      );
      continue;
    }

    if (source.periodEnd && source.periodEnd.getTime() < now.getTime()) {
      skipAs(
        'xtra_expired',
        `The Xtra rate ended on ${source.periodEnd.toISOString().slice(0, 10)}.`,
      );
      continue;
    }

    const parsed = parseShopUrl(source.shopLink, {
      marketplace: 'shopee',
      country,
    });
    if (!parsed.ok) {
      skipAs('invalid_link', parsed.reason);
      continue;
    }

    const programme = source.offerId
      ? input.programmes.get(String(source.offerId))
      : undefined;
    if (!programme) {
      skipAs('no_programme', 'The Xtra sync found no programme for this shop.');
      continue;
    }
    // #2874: the mint treats a programme that disallows cashback as not live.
    // Checked before the brand-page state, which reports it as
    // `cashback_not_allowed` too (#2879), so the skip says it in words.
    if (!isCashbackAllowedOffer(programme)) {
      skipAs(
        'programme_not_live',
        'The partner does not allow cashback on this programme.',
      );
      continue;
    }
    const state = programmeState(programme);
    if (state !== 'live') {
      skipAs(
        'programme_not_live',
        `The programme is ${state.replace(/_/g, ' ')}.`,
      );
      continue;
    }
    const covers = programmeCoversShop(programme, country, parsed.host);
    if (!covers.ok) {
      skipAs('programme_does_not_cover', covers.reason);
      continue;
    }

    const cashback_rate = toPercent(source.cashbackRate);
    if (cashback_rate === null) {
      skipAs('invalid_rate', 'The Xtra rate is not between 0% and 100%.');
      continue;
    }

    const xtra_valid_from = source.periodStart ?? null;
    const xtra_valid_until = source.periodEnd ?? null;
    const windowError = validateXtraWindow(xtra_valid_from, xtra_valid_until);
    if (windowError) {
      skipAs('invalid_xtra_dates', windowError);
      continue;
    }

    const next: XtraImportFields = {
      shop_name,
      shop_url: parsed.url,
      shop_key: parsed.key,
      offer_id: programme._id,
      cashback_rate,
      logo_url: logoOf(source.shopImage),
      xtra_valid_from,
      xtra_valid_until,
    };

    const holder = byKey.get(next.shop_key);
    if (holder && holder.source !== 'involve_xtra') {
      skipAs('admin_added', 'An admin already added this shop by hand.');
      continue;
    }
    const takenInFeed = claimed.get(next.shop_key);
    if (
      (holder && String(holder._id) !== String(current?._id)) ||
      (takenInFeed !== undefined && takenInFeed !== source.shopId)
    ) {
      skipAs(
        'duplicate_shop',
        'Another imported shop already uses this shop link.',
      );
      continue;
    }
    claimed.set(next.shop_key, source.shopId);

    if (!current) {
      create.push({ ...next, involve_shop_id: source.shopId });
      continue;
    }
    const fields = XTRA_IMPORT_FIELDS.filter(
      (field) => !isSame(field, current, next),
    );
    if (!fields.length) {
      skipAs('unchanged', 'Already up to date.');
      continue;
    }
    const set: Partial<XtraImportFields> = {};
    for (const field of fields) {
      (set as Record<string, unknown>)[field] = next[field];
    }
    update.push({
      id: current._id,
      involve_shop_id: source.shopId,
      shop_name,
      set,
      fields,
    });
  }

  const plan = { country, create, update, skip };
  return { ...plan, plan_hash: hashPlan(plan) };
}
