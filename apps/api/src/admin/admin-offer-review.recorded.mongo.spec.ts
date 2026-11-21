import type { Model } from 'mongoose';

import { InvolveShop } from 'src/involve-xtra/schemas/involve-shop.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { TopBrandConfig } from 'src/offer/schemas/top-brand-config.schema';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import { BrandTermsVersion } from 'src/withdraw/schemas/brand-terms-version.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { failCalls } from './brand-grouping/testing/recording-kit';
import {
  SEEDED_AT,
  afterRead,
  brandId,
  fixedId,
  offerId,
  offerRow,
  useOfferRoutesApp,
} from './testing/offer-routes-app';

/**
 * #6402 Part 36: what the root admin controller's offer review routes answer,
 * recorded on today's code before Parts 42 and 43 move the offer methods of
 * `admin.service.ts` behind the data-access layer: approve, reject, the
 * country membership, the member-rate check and the terms history.
 *
 * The app is the real `AdminController` and `AdminService` with the modules
 * these routes run through (`testing/offer-routes-recording.ts`); every other
 * service either injects is a stand-in that refuses any call. The effects each
 * step keeps are listed in `testing/offer-routes-app.ts`.
 *
 * The decoys: every write here is by programme id, so each step that writes
 * has another programme in the same state inserted FIRST (row 11): a write
 * that lost its id would change that row instead. The approve write's
 * unanswered clause (`cashback_allowed: null`) has a step where another admin
 * answers at the seam between the read and the write.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});

const id = (n: number) => offerId(n).toHexString();
const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const approve = (n: number | string, body?: Row): RecordedRequest => ({
  method: 'POST',
  path: `/admin/offer/${typeof n === 'number' ? id(n) : n}/approve`,
  ...(body === undefined ? {} : { body }),
});
const reject = (n: number | string, body: Row): RecordedRequest => ({
  method: 'POST',
  path: `/admin/offer/${typeof n === 'number' ? id(n) : n}/reject`,
  body,
});
const membership = (n: number | string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/offer/${typeof n === 'number' ? id(n) : n}/country-membership`,
  body,
});
const rateCheck = (n: number | string) =>
  get(`/admin/offer/${typeof n === 'number' ? id(n) : n}/member-rate-check`);
const history = (n: number | string) =>
  get(`/admin/offer/${typeof n === 'number' ? id(n) : n}/terms-history`);

/** A row without the listed keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const PENDING = {
  status: 'pending_review',
  disabled: false,
  cashback_allowed: true,
  commission_store: 3,
  commissions: [{ Commission: '5%' }],
};

/** The programmes. Row 11 is inserted first: the decoy of every write. */
function offers(): Row[] {
  return [
    offerRow(11, {
      ...PENDING,
      cashback_allowed: null,
      offer_name: 'Synthetic Decoy Waiting',
    }),
    offerRow(1, {
      status: 'approved',
      disabled: false,
      cashback_allowed: true,
      brand_id: brandId(1),
      commission_store: 3,
      commissions: [{ Commission: '5%' }],
      extra_store: true,
    }),
    without(
      offerRow(2, {
        ...PENDING,
        partner_display_name: '  Synthetic Partner Two  ',
        rejection_reason: 'Synthetic earlier reason',
      }),
      'offer_name',
      'cashback_allowed',
    ),
    without(offerRow(3, PENDING), 'commission_store'),
    offerRow(4, {
      ...PENDING,
      tracking_link: 'https://atrack.example.invalid/c/four',
    }),
    offerRow(5, PENDING),
    offerRow(6, PENDING),
    offerRow(7, {
      status: 'rejected',
      disabled: true,
      cashback_allowed: true,
      rejection_reason: 'Synthetic reason',
    }),
    offerRow(8, { status: 'approved', countries_iso: ['SG'], currency: 'SGD' }),
    offerRow(9, { status: 'approved', countries_iso: ['GLOBAL'] }),
    offerRow(10, { ...PENDING, cashback_allowed: false }),
    without(
      offerRow(12, {
        ...PENDING,
        partner_display_name: 'Synthetic Partner Twelve',
      }),
      'offer_name',
    ),
  ];
}

/** An operator rules record: `allowed` lets a programme go live. */
function rules(
  n: number,
  cashback: 'allowed' | 'prohibited',
  at = SEEDED_AT,
): Row {
  return {
    _id: fixedId(4, n),
    source: 'involve',
    programme_id: String(7000 + n),
    kind: 'operator',
    sequence: 1,
    allowed_methods: [],
    prohibited_methods: [],
    cashback,
    source_url: `https://terms.example.invalid/${7000 + n}`,
    checked_on: at,
    recorded_at: at,
  };
}

const RULES = [2, 3, 4, 7, 10, 11, 12].map((n) => rules(n, 'allowed'));

const TOP_BRANDS: Row = {
  _id: fixedId(8, 1),
  market: 'TH',
  brands: [{ offerId: id(1), cashback: '' }],
  brandsDesktop: [
    { offerId: id(1), cashback: '' },
    { offerId: id(9), cashback: '' },
  ],
  brandsMobile: [{ offerId: id(1), cashback: '' }],
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

const FEE: Row = {
  _id: fixedId(7, 1),
  system: 30,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

function seeds() {
  return {
    offers: offers(),
    rules: [...RULES, rules(6, 'prohibited')],
    topBrands: [TOP_BRANDS],
    fee: [FEE],
  };
}

/** One Shopee Xtra shop linked to a programme. */
function shop(n: number, offer: number, row: Row = {}): Row {
  return {
    _id: fixedId(5, n),
    source: 'involve_shopeextra',
    shopId: 900 + n,
    marketplace: 'shopee',
    shopName: `Synthetic Shop ${n}`,
    shopLink: `https://shop.example.invalid/${n}`,
    trackingLink: `https://track.example.invalid/${n}`,
    country: 'TH',
    offerId: offerId(offer),
    cashbackRate: 2,
    commissionRateRaw: '4%',
    active: true,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** One terms version of programme `offer` (scope, partner, number and row). */
function version(n: number, offer: number, at: string, row: Row = {}): Row {
  return {
    _id: fixedId(6, n),
    scope: 'offer',
    offer_source: 'involve',
    offer_id: 7000 + offer,
    offer_ref: offerId(offer),
    effective_from: new Date(at),
    before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
    after: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
    actor_id: 'seed-admin',
    actor_label: 'seed-admin@example.invalid',
    actor_role: 'superadmin',
    recorded_at: new Date(at),
    ...row,
  };
}

describeLocalMongo(
  'admin offer review routes, recorded responses (#6402 Part 36)',
  () => {
    jest.setTimeout(180_000);
    const { step, connection, side, collectionOf } = useOfferRoutesApp(
      'admin-offer-review',
      baseMongoUri!,
      caller,
      seeds,
    );
    const offerModel = () => connection().model(Offer.name) as Model<Offer>;
    const shopModel = () => connection().model(InvolveShop.name);
    const feeModel = () => connection().model(FeeRate.name);
    const termsModel = () => connection().model(BrandTermsVersion.name);
    const configModel = () => connection().model(TopBrandConfig.name);
    const activityModel = () => connection().model('AdminActivityEvent');

    const failing =
      (target: () => object, method: string, calls: number[]) =>
      async (go: () => Promise<void>) => {
        const spy = failCalls(target(), method, calls);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };

    /**
     * Another writer acts after the route's own programme read (its first
     * `findById`) has answered: the seam between the read and the write.
     */
    const afterTheRead =
      (write: () => Promise<unknown>) => async (go: () => Promise<void>) => {
        const spy = afterRead(offerModel(), 'findById', write);
        try {
          await go();
        } finally {
          spy.mockRestore();
        }
      };
    const setOn = (n: number, fields: Row) => () =>
      side()
        .collection(collectionOf(Offer.name))
        .updateOne({ _id: offerId(n) }, { $set: fields });
    const removeRow = (n: number) => () =>
      side()
        .collection(collectionOf(Offer.name))
        .deleteOne({ _id: offerId(n) });

    // =========================================================================
    // Approve
    // =========================================================================
    step(
      '01-support-is-refused-approve',
      approve(2, { cashback_allowed: true }),
      { as: SUPPORT },
    );
    step(
      '02-custom-role-without-brands-manage-is-refused-approve',
      approve(2, { cashback_allowed: true }),
      { as: CUSTOM(['brands:view']) },
    );
    step('03-custom-role-with-brands-manage-approves', approve(12), {
      as: CUSTOM(['brands:manage']),
    });
    step('04-approve-of-a-bad-id-is-400', approve('not-an-id'));
    step('05-approve-of-a-missing-programme-is-404', approve(99));
    step(
      '06-approve-refuses-an-answer-that-is-not-yes-or-no',
      approve(2, { cashback_allowed: 'yes' }),
    );
    step(
      '07-approve-refuses-a-field-it-does-not-take',
      approve(2, { synthetic: true }),
    );
    step('08-country-team-is-refused-approve-outside-its-markets', approve(8), {
      as: { ...APPROVER, ...THAILAND },
    });
    step(
      '09-country-team-is-refused-approve-of-a-worldwide-programme',
      approve(9),
      {
        as: { ...APPROVER, ...THAILAND },
      },
    );
    step(
      '10-approve-of-an-unanswered-programme-without-an-answer-is-409',
      approve(2),
    );
    step(
      '11-approve-saves-the-answer-and-the-partner-name-of-an-unanswered-programme',
      approve(2, { cashback_allowed: true, notes: 'Synthetic note' }),
    );
    step(
      '12-approve-saves-a-no-answer-of-an-unanswered-programme',
      approve(2, { cashback_allowed: false }),
    );
    step(
      '13-approve-with-the-stored-answer-saves-no-answer',
      approve(10, { cashback_allowed: false }),
    );
    step(
      '14-approve-with-another-answer-than-the-stored-one-is-409',
      approve(10, { cashback_allowed: true }),
    );
    step('15-approve-without-a-member-rate-is-409', approve(3));
    step(
      '16-approve-of-an-accesstrade-link-on-another-partner-is-refused',
      approve(4),
    );
    step('17-approve-without-a-rules-record-is-409', approve(5));
    step('18-approve-when-the-rules-prohibit-cashback-is-409', approve(6));
    step(
      '19-approve-only-of-a-switched-off-rejected-programme-skips-the-go-live-checks',
      approve(7),
    );
    step('20-approve-of-a-live-programme-records-it-again', approve(1));
    step('21-approve-fills-both-names-from-the-partner-name', approve(12));
    step('22-country-team-approves-in-its-market', approve(12), {
      as: { ...APPROVER, ...THAILAND },
    });
    step(
      '23-approve-loses-to-an-answer-saved-after-the-read',
      approve(2, { cashback_allowed: true }),
      { around: afterTheRead(setOn(2, { cashback_allowed: false })) },
    );
    step(
      '24-approve-of-a-programme-removed-after-the-read-is-404',
      approve(12),
      { around: afterTheRead(removeRow(12)) },
    );
    step(
      '25-approve-with-an-answer-of-a-programme-removed-after-the-read-is-409',
      approve(2, { cashback_allowed: true }),
      { around: afterTheRead(removeRow(2)) },
    );
    step('26-approve-programme-read-fails-answers-500', approve(12), {
      around: failing(offerModel, 'findById', [1]),
    });
    step('27-approve-write-fails-answers-500', approve(12), {
      around: failing(offerModel, 'findByIdAndUpdate', [1]),
    });
    step(
      '28-approve-with-an-answer-write-fails-answers-500',
      approve(2, { cashback_allowed: true }),
      {
        around: failing(offerModel, 'findOneAndUpdate', [1]),
      },
    );
    step(
      '29-approve-activity-row-fails-after-the-write-answers-500',
      approve(12),
      {
        around: failing(activityModel, 'create', [1]),
      },
    );

    step('30-approve-without-an-admin-id-records-unknown', approve(12), {
      as: { sub: undefined },
    });

    // =========================================================================
    // Reject
    // =========================================================================
    step(
      '40-viewer-is-refused-reject',
      reject(1, { reason: 'Synthetic reason' }),
      { as: VIEWER },
    );
    step('41-reject-without-a-reason-is-refused', reject(1, {}));
    step('42-reject-with-a-blank-reason-is-400', reject(1, { reason: '   ' }));
    step(
      '43-reject-of-a-bad-id-is-400',
      reject('not-an-id', { reason: 'Synthetic reason' }),
    );
    step(
      '44-reject-of-a-missing-programme-is-404',
      reject(99, { reason: 'Synthetic reason' }),
    );
    step(
      '45-country-team-is-refused-reject-outside-its-markets',
      reject(8, { reason: 'Synthetic reason' }),
      {
        as: { ...APPROVER, ...THAILAND },
      },
    );
    step(
      '46-reject-of-a-top-brand-takes-it-out-of-every-top-brands-list',
      reject(1, { reason: '  Synthetic reason with spaces  ' }),
    );
    step(
      '47-reject-of-a-worldwide-programme-in-one-top-brands-list',
      reject(9, { reason: 'Synthetic reason' }),
    );
    step(
      '48-reject-of-a-programme-in-no-top-brands-list',
      reject(5, { reason: 'Synthetic reason' }),
    );
    step(
      '49-country-team-rejects-in-its-market',
      reject(5, { reason: 'Synthetic reason' }),
      {
        as: { ...APPROVER, ...THAILAND },
      },
    );
    step(
      '50-reject-of-a-programme-removed-after-the-read-is-404',
      reject(5, { reason: 'Synthetic reason' }),
      { around: afterTheRead(removeRow(5)) },
    );
    step(
      '51-reject-write-fails-answers-500',
      reject(5, { reason: 'Synthetic reason' }),
      {
        around: failing(offerModel, 'findByIdAndUpdate', [1]),
      },
    );
    step(
      '52-reject-top-brands-write-fails-after-the-write-answers-500',
      reject(1, { reason: 'Synthetic reason' }),
      {
        around: failing(configModel, 'updateOne', [1]),
      },
    );
    step(
      '53-reject-activity-row-fails-answers-500',
      reject(5, { reason: 'Synthetic reason' }),
      {
        around: failing(activityModel, 'create', [1]),
      },
    );

    step(
      '54-reject-without-an-admin-id-records-unknown',
      reject(5, { reason: 'Synthetic reason' }),
      {
        as: { sub: undefined },
      },
    );

    // =========================================================================
    // Country membership
    // =========================================================================
    step(
      '60-approver-is-refused-the-country-membership',
      membership(1, { market: 'SG', op: 'add' }),
      {
        as: APPROVER,
      },
    );
    step(
      '61-custom-role-with-brands-manage-is-refused-a-super-admin-route',
      membership(1, { market: 'SG', op: 'add' }),
      { as: CUSTOM(['brands:manage']) },
    );
    step(
      '62-country-membership-refuses-a-three-letter-market',
      membership(1, { market: 'THA', op: 'add' }),
    );
    step(
      '63-country-membership-refuses-an-unknown-op',
      membership(1, { market: 'SG', op: 'toggle' }),
    );
    step(
      '64-country-membership-refuses-an-unregistered-country',
      membership(1, { market: 'ZZ', op: 'add' }),
    );
    step(
      '65-country-team-is-refused-a-market-outside-its-own',
      membership(1, { market: 'SG', op: 'add' }),
      {
        as: THAILAND,
      },
    );
    step(
      '66-country-membership-of-a-bad-id-is-400',
      membership('not-an-id', { market: 'SG', op: 'add' }),
    );
    step(
      '67-country-membership-of-a-missing-programme-is-404',
      membership(99, { market: 'SG', op: 'add' }),
    );
    step(
      '68-country-team-is-refused-a-programme-outside-its-markets',
      membership(8, { market: 'TH', op: 'add' }),
      { as: THAILAND },
    );
    step(
      '69-country-membership-adds-a-market-in-lower-case',
      membership(1, { market: 'sg', op: 'add' }),
    );
    step(
      '70-country-membership-adds-a-market-it-has-and-keeps-one-copy',
      membership(1, { market: 'TH', op: 'add' }),
    );
    step(
      '71-country-membership-removes-a-market',
      membership(1, { market: 'TH', op: 'remove' }),
    );
    step(
      '72-country-team-adds-its-own-market',
      membership(1, { market: 'TH', op: 'add' }),
      { as: THAILAND },
    );
    step(
      '73-country-membership-answers-only-the-text-codes',
      membership(13, { market: 'SG', op: 'add' }),
      { more: { offers: [offerRow(13, { countries_iso: ['TH', 42, null] })] } },
    );
    step(
      '74-country-membership-of-a-programme-removed-after-the-read-answers-no-markets',
      membership(5, { market: 'SG', op: 'add' }),
      { around: afterTheRead(removeRow(5)) },
    );
    step(
      '75-country-membership-write-fails-answers-500',
      membership(5, { market: 'SG', op: 'add' }),
      {
        around: failing(offerModel, 'findByIdAndUpdate', [1]),
      },
    );

    // =========================================================================
    // Member-rate check
    // =========================================================================
    step(
      '80-custom-role-without-brands-view-is-refused-the-rate-check',
      rateCheck(1),
      {
        as: CUSTOM(['offers:view']),
      },
    );
    step(
      '81-viewer-reads-the-rate-check-of-a-programme-within-the-limit',
      rateCheck(1),
      { as: VIEWER },
    );
    step('82-rate-check-of-a-bad-id-is-400', rateCheck('not-an-id'));
    step('83-rate-check-of-a-missing-programme-is-404', rateCheck(99));
    step(
      '84-country-team-is-refused-the-rate-check-outside-its-markets',
      rateCheck(8),
      {
        as: { ...VIEWER, ...THAILAND },
      },
    );
    step(
      '85-country-team-reads-the-rate-check-of-a-worldwide-programme',
      rateCheck(9),
      {
        as: { ...VIEWER, ...THAILAND },
      },
    );
    step('86-rate-check-of-a-programme-with-no-member-rate', rateCheck(3));
    step('87-rate-check-of-a-member-rate-above-the-limit', rateCheck(14), {
      more: {
        offers: [
          offerRow(14, {
            commission_store: 4,
            commissions: [{ Commission: '5%' }],
          }),
        ],
      },
    });
    step(
      '88-rate-check-with-no-fee-row-takes-the-30-percent-fallback',
      rateCheck(14),
      {
        more: {
          fee: [],
          offers: [
            offerRow(14, {
              commission_store: 4,
              commissions: [{ Commission: '5%' }],
            }),
          ],
        },
      },
    );
    step('89-rate-check-with-a-20-percent-fee', rateCheck(14), {
      more: {
        fee: [{ ...FEE, system: 20 }],
        offers: [
          offerRow(14, {
            commission_store: 4,
            commissions: [{ Commission: '5%' }],
          }),
        ],
      },
    });
    step(
      '90-rate-check-reads-the-active-xtra-shops-of-the-programme-only',
      rateCheck(1),
      {
        more: {
          // Decoys: a switched-off shop, another source's shop, another
          // programme's shop; each would be above the limit.
          shops: [
            shop(1, 1, { cashbackRate: 9 }),
            shop(2, 1, { cashbackRate: 9, active: false }),
            shop(3, 1, { cashbackRate: 9, source: 'synthetic_other_source' }),
            shop(4, 2, { cashbackRate: 9 }),
            shop(5, 1, { cashbackRate: 1 }),
          ],
        },
      },
    );
    step(
      '91-rate-check-with-the-refusal-switch-on-says-saves-above-are-refused',
      rateCheck(14),
      {
        switches: { MEMBER_RATE_CEILING_REFUSE_ENABLED: '1' },
        more: {
          offers: [
            offerRow(14, {
              commission_store: 4,
              commissions: [{ Commission: '5%' }],
            }),
          ],
        },
      },
    );
    step('92-rate-check-with-the-refusal-switch-at-dry-run', rateCheck(14), {
      switches: { MEMBER_RATE_CEILING_REFUSE_ENABLED: 'dry-run' },
      more: {
        offers: [
          offerRow(14, {
            commission_store: 4,
            commissions: [{ Commission: '5%' }],
          }),
        ],
      },
    });
    step('93-rate-check-programme-read-fails-answers-500', rateCheck(1), {
      around: failing(offerModel, 'findById', [1]),
    });
    step('94-rate-check-shop-read-fails-answers-500', rateCheck(1), {
      around: failing(shopModel, 'find', [1]),
    });
    step('95-rate-check-fee-read-fails-answers-500', rateCheck(1), {
      around: failing(feeModel, 'findOne', [1]),
    });

    // =========================================================================
    // Terms history
    // =========================================================================
    step(
      '100-custom-role-without-brands-view-is-refused-the-terms-history',
      history(1),
      {
        as: CUSTOM(['offers:view']),
      },
    );
    step('101-terms-history-of-a-bad-id-is-400', history('not-an-id'));
    step('102-terms-history-of-a-missing-programme-is-404', history(99));
    step(
      '103-country-team-is-refused-the-terms-history-outside-its-markets',
      history(8),
      {
        as: { ...VIEWER, ...THAILAND },
      },
    );
    step('104-terms-history-of-a-programme-with-none-is-empty', history(1), {
      as: VIEWER,
    });
    step(
      '105-terms-history-lists-the-programmes-versions-newest-first',
      history(1),
      {
        more: {
          terms: [
            // Inserted against the answer's order; two share an instant and are
            // ordered by id, newest first.
            version(1, 1, '2026-11-02T00:00:00.000Z'),
            version(3, 1, '2026-11-04T00:00:00.000Z', {
              before: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
              after: { max_cap: 120, member_rate: 3.5, cap_currency: 'THB' },
            }),
            version(2, 1, '2026-11-04T00:00:00.000Z', {
              before: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
              after: { max_cap: 150, member_rate: 3, cap_currency: 'THB' },
            }),
            // Decoys, each differing in one clause of the read.
            version(4, 1, '2026-11-05T00:00:00.000Z', {
              scope: 'fee_structure',
            }),
            version(5, 1, '2026-11-05T00:00:00.000Z', {
              offer_source: 'optimise',
            }),
            version(6, 1, '2026-11-05T00:00:00.000Z', { offer_id: 7099 }),
            version(7, 1, '2026-11-05T00:00:00.000Z', {
              offer_ref: offerId(2),
            }),
            // Not listed: no listed term moved (none to 0 on the cap).
            version(8, 1, '2026-11-06T00:00:00.000Z', {
              before: { max_cap: null, member_rate: 3, cap_currency: null },
              after: { max_cap: 0, member_rate: 3, cap_currency: null },
            }),
          ],
        },
      },
    );
    step(
      '106-terms-history-fills-an-older-versions-cap-currency-from-the-next-newer',
      history(1),
      {
        more: {
          terms: [
            version(1, 1, '2026-11-02T00:00:00.000Z', {
              before: { max_cap: 100, member_rate: 3 },
              after: { max_cap: 120, member_rate: 3 },
            }),
            version(2, 1, '2026-11-03T00:00:00.000Z', {
              before: { max_cap: 120, member_rate: 3, cap_currency: 'USD' },
              after: { max_cap: 130, member_rate: 3, cap_currency: 'THB' },
            }),
          ],
        },
      },
    );
    step('107-terms-history-shows-at-most-50-and-counts-them-all', history(1), {
      more: {
        terms: Array.from({ length: 51 }, (_, i) =>
          version(
            20 + i,
            1,
            `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T0${i % 10}:00:00.000Z`,
            {
              before: { max_cap: 100 + i, member_rate: 3, cap_currency: 'THB' },
              after: { max_cap: 101 + i, member_rate: 3, cap_currency: 'THB' },
            },
          ),
        ),
      },
    });
    step(
      '108-terms-history-of-a-programme-stored-with-a-text-id-reads-both-keys',
      history(15),
      {
        more: {
          offers: [offerRow(15, { offer_id: '7015' })],
          terms: [
            version(9, 15, '2026-11-02T00:00:00.000Z'),
            version(10, 15, '2026-11-03T00:00:00.000Z', { offer_id: null }),
            version(11, 15, '2026-11-04T00:00:00.000Z', { offer_id: 7016 }),
          ],
        },
      },
    );
    step(
      '109-terms-history-of-a-programme-with-no-partner-reads-involve',
      history(16),
      {
        more: {
          offers: [without(offerRow(16), 'source')],
          terms: [
            version(12, 16, '2026-11-02T00:00:00.000Z'),
            version(13, 16, '2026-11-03T00:00:00.000Z', {
              offer_source: 'manual',
            }),
          ],
        },
      },
    );
    step(
      '110-terms-history-of-a-worldwide-programme-for-a-country-team',
      history(9),
      {
        as: { ...VIEWER, ...THAILAND },
        more: { terms: [version(14, 9, '2026-11-02T00:00:00.000Z')] },
      },
    );
    step(
      '113-terms-history-of-a-programme-whose-text-id-is-not-a-number-reads-no-id',
      history(17),
      {
        more: {
          offers: [offerRow(17, { offer_id: 'synthetic-text-id' })],
          terms: [
            version(15, 17, '2026-11-02T00:00:00.000Z', { offer_id: null }),
            version(16, 17, '2026-11-03T00:00:00.000Z', { offer_id: 7017 }),
          ],
        },
      },
    );
    step(
      '114-terms-history-of-versions-with-no-actor-text-dates-and-zero-rates',
      history(1),
      {
        more: {
          terms: [
            version(17, 1, '2026-11-02T00:00:00.000Z', {
              actor_id: null,
              actor_label: '',
              actor_role: 42,
            }),
            version(18, 1, '2026-11-03T00:00:00.000Z', {
              effective_from: '2026-11-03T06:00:00.000Z',
              before: { max_cap: 120, member_rate: 0, cap_currency: 'THB' },
              after: { max_cap: 120, member_rate: 3, cap_currency: 'THB' },
            }),
            version(19, 1, '2026-11-04T00:00:00.000Z', {
              effective_from: 'not a date',
              before: { max_cap: 130, member_rate: 3, cap_currency: 'THB' },
              after: { max_cap: 140, member_rate: 3, cap_currency: 'THB' },
            }),
            version(20, 1, '2026-11-05T00:00:00.000Z', { effective_from: 7 }),
          ],
        },
      },
    );
    step('111-terms-history-programme-read-fails-answers-500', history(1), {
      around: failing(offerModel, 'findById', [1]),
    });
    step('112-terms-history-version-read-fails-answers-500', history(1), {
      around: failing(termsModel, 'find', [1]),
    });
  },
);
