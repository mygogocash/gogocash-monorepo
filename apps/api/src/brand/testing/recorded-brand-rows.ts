import { Types, type Connection } from 'mongoose';

/** Fixed ids. A hex constructor does not advance the ObjectId counter. */
const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(n.toString(16).padStart(24, '0'));

const t0 = new Date('2026-11-15T05:00:00.000Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);

export const B = {
  decoy: oid(1),
  bulkDecoy: oid(16),
  zebra: oid(2),
  alpha: oid(3),
  middle: oid(4),
  global: oid(5),
  empty: oid(6),
  routed: oid(7),
  switched: oid(8),
  linked: oid(9),
  clean: oid(10),
  taken: oid(11),
  bulk: oid(12),
  imports: oid(13),
  media: oid(14),
  warn: oid(15),
};

export const O = {
  decoy: oid(101),
  alphaVn: oid(102),
  alphaTh: oid(103),
  zebraTh: oid(104),
  middleVn: oid(105),
  routeDecoy: oid(108),
  routeHigh: oid(106),
  routeLow: oid(107),
  linked: oid(109),
  switched: oid(110),
  importOffer: oid(111),
  candLinked: oid(114),
  candManual: oid(115),
  candUnavailable: oid(116),
  candRejected: oid(117),
  candOther: oid(118),
  candZulu: oid(112),
  candAlpha: oid(113),
};

const R = { decoy: oid(201), high: oid(202), low: oid(203) };

export const I = {
  other: oid(301),
  rejected: oid(302),
  older: oid(303),
  newer: oid(304),
};

export const A = { absent: oid(909) };

export const hex = (id: Types.ObjectId) => id.toHexString();

type Row = Record<string, unknown>;

function brand(
  id: Types.ObjectId,
  name: string,
  slug: string,
  extra: Row = {},
): Row {
  return {
    _id: id,
    brand_name: name,
    brand_slug: slug,
    default_country: 'Thailand',
    is_global: false,
    disabled: false,
    route_mode: 'legacy',
    categories: [],
    description: '',
    createdAt: at(1),
    updatedAt: at(1),
    ...extra,
  };
}

function offer(
  id: Types.ObjectId,
  brandId: Types.ObjectId | undefined,
  name: string,
  iso: 'TH' | 'VN',
  extra: Row = {},
): Row {
  return {
    _id: id,
    ...(brandId ? { brand_id: brandId } : {}),
    offer_id: Number.parseInt(id.toHexString().slice(-6), 16),
    merchant_id: 700000 + Number.parseInt(id.toHexString().slice(-4), 16),
    offer_name: name,
    offer_name_display: name,
    partner_display_name: name,
    source: 'manual',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    countries: iso === 'VN' ? 'Vietnam' : 'Thailand',
    countries_iso: [iso],
    currency: 'THB',
    tracking_link: 'https://shop.example/tracked',
    sync_mode: 'manual',
    createdAt: at(2),
    updatedAt: at(2),
    ...extra,
  };
}

function candidate(id: Types.ObjectId, name: string, extra: Row = {}): Row {
  return offer(id, undefined, name, 'TH', {
    source: 'involve',
    status: 'pending_review',
    sync_mode: 'managed',
    ...extra,
  });
}

/**
 * Synthetic rows only. Decoys are inserted before the rows they guard.
 * Sort keys disagree with this insertion order.
 */
export async function reseedBrandRecordings(
  connection: Connection,
): Promise<void> {
  const db = connection.db;
  if (!db) throw new Error('recorded brand seed: no database');
  for (const name of [
    'brands',
    'offers',
    'brand_routes',
    'affiliate_product_imports',
    'brand_groupings',
    'admin_activity_events',
    'brand_terms_versions',
  ]) {
    await db.collection(name).deleteMany({});
  }

  await db.collection('brands').insertMany([
    brand(B.bulkDecoy, '87 Bulk Shop', 'bulk-decoy', { disabled: true }),
    brand(B.decoy, '00 Decoy', 'decoy-slug', {
      disabled: true,
      former_slugs: ['alpha-old'],
    }),
    brand(B.zebra, '30 Zebra', 'zebra-shop'),
    brand(B.empty, '50 Empty', 'empty-shop'),
    brand(B.global, '40 Global', 'global-shop', { is_global: true }),
    brand(B.routed, '55 Routed', 'routed-shop', {
      route_mode: 'route-priority',
      default_country: 'Vietnam',
    }),
    brand(B.switched, '60 Switched', 'switched-shop', {
      disabled: true,
      switched_off: {
        reason: 'Paused',
        by_id: 'recorder-admin',
        by: 'recorder@example.invalid',
        at: at(3),
        offer_ids: [O.switched],
      },
    }),
    brand(B.linked, '70 Linked', 'linked-shop'),
    brand(B.clean, '80 Clean', 'clean-shop'),
    brand(B.taken, '85 Taken', 'taken-brand', { shop_slug: 'taken-shop' }),
    brand(B.bulk, '87 Bulk Shop', 'bulk-shop'),
    brand(B.imports, '88 Imports', 'imports-shop'),
    brand(B.media, '89 Media', 'media-shop'),
    brand(B.warn, '92 Warn', 'warn-shop'),
    brand(B.alpha, '10 Alpha', 'alpha-shop', {
      former_slugs: ['alpha-old'],
      countries: ['TH'],
    }),
    brand(B.middle, '20 Middle', 'middle-shop', {
      default_country: 'Vietnam',
    }),
  ]);

  await db.collection('offers').insertMany([
    offer(O.decoy, B.alpha, '00 Decoy Variant', 'TH', { disabled: true }),
    offer(O.alphaVn, B.alpha, '90 Alpha Vietnam', 'VN'),
    offer(O.alphaTh, B.alpha, '10 Alpha Thailand', 'TH'),
    offer(O.zebraTh, B.zebra, '30 Zebra Thailand', 'TH'),
    offer(O.middleVn, B.middle, '20 Middle Vietnam', 'VN'),
    offer(O.routeDecoy, B.routed, '00 Decoy Route', 'TH', { disabled: true }),
    offer(O.routeHigh, B.routed, '90 High Priority', 'TH'),
    offer(O.routeLow, B.routed, '10 Low Priority', 'TH'),
    offer(O.linked, B.linked, '70 Linked Offer', 'TH'),
    offer(O.switched, B.switched, '60 Hidden Offer', 'TH', { disabled: true }),
    offer(O.importOffer, B.imports, '88 Import Offer', 'TH'),
    candidate(O.candLinked, '000 Linked Decoy', { brand_id: B.alpha }),
    candidate(O.candManual, '001 Manual Decoy', { sync_mode: 'manual' }),
    candidate(O.candUnavailable, '002 Unavailable Decoy', {
      partner_availability: 'unavailable',
    }),
    candidate(O.candRejected, '003 Rejected Decoy', { status: 'rejected' }),
    candidate(O.candOther, '004 Other Source Decoy', { source: 'manual' }),
    candidate(O.candZulu, '900 Zulu Candidate'),
    candidate(O.candAlpha, '100 Alpha Candidate'),
  ]);

  await db.collection('brand_routes').insertMany([
    {
      _id: R.decoy,
      brand_id: B.routed,
      integration_id: O.routeDecoy,
      country: 'Thailand',
      priority: 0,
      enabled: false,
      createdAt: at(1),
      updatedAt: at(1),
    },
    {
      _id: R.high,
      brand_id: B.routed,
      integration_id: O.routeHigh,
      country: 'Thailand',
      priority: 9,
      enabled: true,
      createdAt: at(1),
      updatedAt: at(1),
    },
    {
      _id: R.low,
      brand_id: B.routed,
      integration_id: O.routeLow,
      country: 'Thailand',
      priority: 5,
      enabled: true,
      createdAt: at(9),
      updatedAt: at(9),
    },
  ]);

  const imported = (
    id: Types.ObjectId,
    brandId: Types.ObjectId,
    externalId: string,
    title: string,
    status: string,
    minutes: number,
  ): Row => ({
    _id: id,
    brand_id: brandId,
    integration_id: brandId.equals(B.imports) ? O.importOffer : O.alphaTh,
    external_product_id: externalId,
    partner_title: title,
    status,
    partner_availability: 'unknown',
    partner_last_synced_at: at(minutes),
    partner_last_sync_state: 'succeeded',
    createdAt: at(minutes),
    updatedAt: at(minutes),
  });
  await db
    .collection('affiliate_product_imports')
    .insertMany([
      imported(
        I.other,
        B.alpha,
        'sku-newer',
        '00 Other Brand',
        'pending_review',
        50,
      ),
      imported(
        I.rejected,
        B.imports,
        'sku-rejected',
        '00 Rejected',
        'rejected',
        40,
      ),
      imported(
        I.older,
        B.imports,
        'sku-older',
        '20 Older',
        'pending_review',
        10,
      ),
      imported(
        I.newer,
        B.imports,
        'sku-newer',
        '10 Newer',
        'pending_review',
        30,
      ),
    ]);

  const groupings: Row[] = [
    {
      _id: oid(400),
      request_id: 'grouping-decoy-undone',
      status: 'undone',
      brand_id: B.alpha,
      country: 'TH',
      applied_at: at(100),
      brand_after: { brand_name: '00 Decoy Group' },
      links: [{ offer_id: O.linked, before_brand_id: B.warn }],
      createdAt: at(1),
      updatedAt: at(1),
    },
    {
      _id: oid(399),
      request_id: 'grouping-decoy-other-brand',
      status: 'applied',
      brand_id: B.alpha,
      country: 'VN',
      applied_at: at(99),
      brand_after: { brand_name: '00 Other Brand Group' },
      links: [{ offer_id: O.linked, before_brand_id: B.alpha }],
      createdAt: at(1),
      updatedAt: at(1),
    },
  ];
  for (let i = 0; i < 21; i += 1) {
    groupings.push({
      _id: oid(401 + i),
      request_id: `grouping-warn-${i}`,
      status: 'applied',
      brand_id: B.alpha,
      country: 'TH',
      applied_at: at(i),
      brand_after: { brand_name: `Into ${String(i).padStart(2, '0')}` },
      links: [{ offer_id: O.linked, before_brand_id: B.warn }],
      createdAt: at(1),
      updatedAt: at(1),
    });
  }
  await db.collection('brand_groupings').insertMany(groupings);
}
