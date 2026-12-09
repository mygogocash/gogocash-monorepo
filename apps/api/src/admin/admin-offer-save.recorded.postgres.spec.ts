import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import {
  SEEDED_AT,
  brandId,
  fixedId,
  offerId,
  offerRow,
  useAdminF7OfferRoutesApp,
  type OfferPortBucket,
  type OfferStepOptions as StepOptions,
} from './admin-f7-offers.kit';
import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';

/**
 * #6402 Part 36: what the root admin controller's offer save routes answer,
 * recorded on today's code before Parts 42 and 43 move the offer methods of
 * `admin.service.ts` behind the data-access layer: the brand page's save
 * (`PATCH /admin/update-offer/:id`), the Upsize event save, the tracking link
 * save and the one-step accept of a partner currency.
 *
 * The app is the real `AdminController` and `AdminService` with the modules
 * these routes run through (`testing/offer-routes-recording.ts`); the effects
 * each step keeps are listed in `testing/offer-routes-app.ts`.
 *
 * THE INTEGRITY SWITCH. Every save runs through
 * `categoryIntegrity.withNormalWrite`, which reads the row `{ key:
 * 'category-integrity' }` of `policy_integrity_states`: no row is the legacy
 * world (the write runs with no session and the history rows follow it), a
 * ready row is the enforced world (one transaction), any other row answers
 * 503. Each step seeds the state its name gives (`state`): legacy steps have
 * no word for it, and the others say `enforced` or `not-ready` after their
 * number.
 *
 * THE SWITCHES. The member-rate refusal (`MEMBER_RATE_CEILING_REFUSE_ENABLED`),
 * the caps' currency guard (`PROGRAM_CAP_CURRENCY_GUARD_ENABLED`) and the
 * Manual fee (`PROGRAM_MANUAL_FEE_ENABLED`) are unset unless a step sets one,
 * and every step undoes what it set.
 *
 * THE DECOYS. Row 11 (and row 12 for a partner currency) is in the same state
 * as the row a step saves and is inserted FIRST: a write that lost its id
 * would change it. Each clause of the partner currency write has a step where
 * another writer changes that one field at the seam between the read and the
 * write.
 */
const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_IDENTITY = { sub: '', username: '' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});

const id = (n: number) => offerId(n).toHexString();
const path = (n: number | string) => (typeof n === 'number' ? id(n) : n);
const save = (n: number | string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/update-offer/${path(n)}`,
  body,
});
const upsize = (n: number | string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/offer/${path(n)}/upsize`,
  body,
});
const tracking = (n: number | string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/offer/${path(n)}/tracking`,
  body,
});
const accept = (n: number | string, body: Row): RecordedRequest => ({
  method: 'PATCH',
  path: `/admin/offer/${path(n)}/partner-currency`,
  body,
});

/** A multipart save with image files, as the brand page sends one. */
const BOUNDARY = 'SyntheticBoundary36';
function saveWithImages(
  n: number,
  fields: Record<string, string>,
  files: Array<{ field: string; name: string }>,
): RecordedRequest {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
    );
  }
  for (const file of files) {
    parts.push(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.name}"\r\nContent-Type: image/png\r\n\r\nsynthetic image bytes of ${file.name}\r\n`,
    );
  }
  return {
    method: 'PATCH',
    path: `/admin/update-offer/${id(n)}`,
    headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` },
    body: `${parts.join('')}--${BOUNDARY}--\r\n`,
  };
}

/** A row without the listed keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const LIVE: Row = {
  status: 'approved',
  disabled: false,
  cashback_allowed: true,
  brand_id: brandId(1),
  commission_store: 3,
  commissions: [{ Commission: '5%' }],
  max_cap: 100,
  fee_mode: 'auto',
  extra_store: false,
  is_platform: false,
  lookup_value: 'synthetic-one',
  tracking_link: 'https://involve.example.invalid/one',
  preview_url: 'https://one.example.invalid/',
  merchant_domains: ['one.example.invalid'],
  offer_display_tags: [],
};

const HELD: Row = {
  ...LIVE,
  currency: 'THB',
  max_cap: 100,
  upsize_max_cap: 20,
  partner_currency_held: { currency: 'VND', kept: 'THB', since: SEEDED_AT },
};

/** The programmes. Rows 11 and 12 are inserted first: the decoys. */
function offers(): Row[] {
  return [
    offerRow(11, { ...LIVE, offer_name: 'Synthetic Decoy Live' }),
    offerRow(12, { ...HELD, offer_name: 'Synthetic Decoy Held' }),
    offerRow(1, { ...LIVE, offer_name: 'Synthetic Live One' }),
    without(
      offerRow(2, {
        ...LIVE,
        status: 'pending_review',
        partner_display_name: 'Synthetic Partner Two',
        rejection_reason: 'Synthetic earlier reason',
      }),
      'cashback_allowed',
      'offer_name',
    ),
    offerRow(3, {
      ...LIVE,
      disabled: true,
      partner_availability: 'unavailable',
    }),
    without(offerRow(4, { ...LIVE, disabled: true }), 'commission_store'),
    offerRow(5, { ...LIVE, disabled: true }),
    offerRow(6, {
      ...LIVE,
      source: 'accesstrade',
      tracking_link: 'https://atrack.example.invalid/six',
    }),
    offerRow(7, { ...LIVE, countries_iso: ['SG'], currency: 'SGD' }),
    offerRow(8, {
      ...LIVE,
      cap_currency: 'USD',
      max_cap: 100,
      upsize_max_cap: 20,
    }),
    offerRow(9, HELD),
    without(offerRow(10, { ...HELD, max_cap: 50 }), 'upsize_max_cap'),
    offerRow(13, { ...LIVE, source: 'manual' }),
    offerRow(14, { ...LIVE, currency: 'VND', countries_iso: ['VN'] }),
    without(
      offerRow(15, {
        ...LIVE,
        status: 'pending_review',
        cashback_allowed: true,
      }),
      'offer_name',
    ),
  ];
}

/** An operator rules record: `allowed` lets a programme go live. */
function rules(n: number, cashback: 'allowed' | 'prohibited'): Row {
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
    checked_on: SEEDED_AT,
    recorded_at: SEEDED_AT,
  };
}

const topBrandEntry = (n: number) => ({ offerId: id(n), cashback: '' });
const topBrands = (desktop: number[], mobile = desktop): Row => ({
  _id: fixedId(8, 1),
  market: 'TH',
  brands: desktop.map(topBrandEntry),
  brandsDesktop: desktop.map(topBrandEntry),
  brandsMobile: mobile.map(topBrandEntry),
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
});

const FEE: Row = {
  _id: fixedId(7, 1),
  system: 30,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

/** An active policy category a raw category name can resolve to. */
const ACTIVE_CATEGORY: Row = {
  _id: fixedId(10, 1),
  name: 'Synthetic Fashion',
  name_normalized: 'synthetic fashion',
  lifecycle_status: 'active',
  revision: 1,
  createdAt: SEEDED_AT,
  updatedAt: SEEDED_AT,
};

function seeds() {
  return {
    offers: offers(),
    rules: [1, 2, 3, 4, 6, 11, 15].map((n) => rules(n, 'allowed')),
    topBrands: [topBrands([11, 1], [11])],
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

const REFUSE = { MEMBER_RATE_CEILING_REFUSE_ENABLED: '1' };
const REFUSE_DRY_RUN = { MEMBER_RATE_CEILING_REFUSE_ENABLED: 'dry-run' };
const GUARD = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: '1' };
const GUARD_DRY_RUN = { PROGRAM_CAP_CURRENCY_GUARD_ENABLED: 'dry-run' };
const MANUAL_FEE = { PROGRAM_MANUAL_FEE_ENABLED: '1' };

const ENFORCED: StepOptions = { state: 'ready' };
const NOT_READY: StepOptions = { state: 'applying' };

describePg(
  'admin offer save routes, recorded responses (#6402 Part 36)',
  () => {
    jest.setTimeout(240_000);
    const { step, failOnPort, hookPort } = useAdminF7OfferRoutesApp(
      'admin-offer-save',
      caller,
      seeds,
    );

    const failing =
      (bucket: OfferPortBucket, method: string, nth = 1) =>
      async (go: () => Promise<void>) => {
        const restore = failOnPort(bucket, method, nth);
        try {
          await go();
        } finally {
          restore();
        }
      };

    const throwing =
      (bucket: OfferPortBucket, method: string, nth: number, error: unknown) =>
      async (go: () => Promise<void>) => {
        const restore = failOnPort(bucket, method, nth, () => error);
        try {
          await go();
        } finally {
          restore();
        }
      };

    const changedAfterTheRead =
      (
        n: number,
        fields: Row,
        bucket: OfferPortBucket = 'offerSave',
        method = 'programmeToAccept',
      ) =>
      async (go: () => Promise<void>) => {
        const restore = hookPort(bucket, method, 'after', async (pgCtx) => {
          if ('max_cap' in fields) {
            await pgCtx.pool.query(
              `UPDATE ${pgCtx.schema}.offers SET max_cap = $1::numeric WHERE id = $2`,
              [String(fields.max_cap), id(n)],
            );
          } else if ('upsize_max_cap' in fields) {
            await pgCtx.pool.query(
              `UPDATE ${pgCtx.schema}.offers SET upsize_max_cap = $1::numeric WHERE id = $2`,
              [String(fields.upsize_max_cap), id(n)],
            );
          } else if ('currency' in fields) {
            await pgCtx.pool.query(
              `UPDATE ${pgCtx.schema}.offers SET currency = $1 WHERE id = $2`,
              [String(fields.currency), id(n)],
            );
          } else if ('partner_currency_held.kept' in fields) {
            await pgCtx.pool.query(
              `UPDATE ${pgCtx.schema}.offers SET partner_currency_held = jsonb_set(partner_currency_held, '{kept}', $1::jsonb) WHERE id = $2`,
              [JSON.stringify(fields['partner_currency_held.kept']), id(n)],
            );
          } else if ('partner_currency_held.currency' in fields) {
            await pgCtx.pool.query(
              `UPDATE ${pgCtx.schema}.offers SET partner_currency_held = jsonb_set(partner_currency_held, '{currency}', $1::jsonb) WHERE id = $2`,
              [JSON.stringify(fields['partner_currency_held.currency']), id(n)],
            );
          }
        });
        try {
          await go();
        } finally {
          restore();
        }
      };

    // =========================================================================
    // PATCH /admin/update-offer/:id, the legacy world (no switch row)
    // =========================================================================
    // --- the gates and the refusals before any read -------------------------
    step(
      '001-approver-is-refused-the-brand-save',
      save(1, { offer_name_display: 'X' }),
      { as: APPROVER },
    );
    step(
      '002-custom-role-with-brands-manage-is-refused-the-brand-save',
      save(1, { offer_name_display: 'X' }),
      { as: CUSTOM(['brands:manage']) },
    );
    step(
      '003-brand-save-refuses-a-field-it-does-not-take',
      save(1, { synthetic: 'x' }),
    );
    step('004-brand-save-refuses-a-negative-max-cap', save(1, { max_cap: -1 }));
    step(
      '005-brand-save-refuses-a-link-with-a-password',
      save(1, {
        tracking_link: 'https://user:secret@involve.example.invalid/one',
      }),
    );
    step(
      '006-brand-save-refuses-a-link-to-an-internal-host',
      save(1, {
        tracking_link: 'https://shop.internal/one',
      }),
    );
    step(
      '007-brand-save-refuses-a-text-that-is-not-a-link',
      save(1, { tracking_link: 'not a link' }),
    );

    // --- the admin's markets ---------------------------------------------------
    step(
      '010-country-team-saves-a-programme-in-its-market',
      save(1, { offer_name_display: 'Synthetic TH Name' }),
      {
        as: THAILAND,
      },
    );
    step(
      '011-country-team-is-refused-a-programme-outside-its-markets',
      save(7, { offer_name_display: 'X' }),
      {
        as: THAILAND,
      },
    );
    step(
      '012-country-team-saving-a-missing-programme-is-404',
      save(99, { offer_name_display: 'X' }),
      {
        as: THAILAND,
      },
    );
    step(
      '013-brand-save-of-a-missing-programme-is-404',
      save(99, { offer_name_display: 'X' }),
    );
    step(
      '014-brand-save-of-a-bad-id-is-400',
      save('not-an-id', { offer_name_display: 'X' }),
    );

    // --- the fields the save writes ---------------------------------------------
    step(
      '020-brand-save-writes-the-brand-info-and-records-the-programme-change',
      save(1, {
        offer_name_display: 'Synthetic Display Name',
        lookup_value: '  synthetic-new-lookup  ',
        offer_display_tags: JSON.stringify(['new', 'hot']),
        brand_color: '#abcdef',
        custom_terms: 'Synthetic custom terms',
        note_to_user: 'Synthetic note to the member',
        tracking_subtitle: 'Synthetic tracking subtitle',
        confirm_subtitle: 'Synthetic confirm subtitle',
        is_platform: 'true',
      }),
    );
    step(
      '021-brand-save-with-a-blank-lookup-keeps-the-stored-one',
      save(1, { lookup_value: '   ' }),
    );
    step(
      '022-brand-save-without-an-admin-identity-writes-no-programme-row',
      save(1, {
        custom_terms: 'Synthetic terms with no identity',
      }),
      { as: NO_IDENTITY },
    );
    step(
      '023-brand-save-of-rates-and-caps-records-a-terms-version',
      save(1, {
        commission_store: '2.5',
        max_cap: '150',
        fee_mode: 'manual',
        competitor_rates: JSON.stringify([
          {
            platform: 'shopback',
            net_rate_percent: 2,
            as_of: '2026-11-01',
            caveat: 'in_app_only',
          },
        ]),
      }),
    );
    step(
      '024-brand-save-of-the-same-rates-records-no-version-and-no-change',
      save(1, {
        commission_store: '3',
        max_cap: '100',
      }),
    );
    step(
      '025-brand-save-of-a-member-rate-above-the-limit-is-saved-and-flagged',
      save(1, {
        commission_store: '4',
      }),
      {
        more: {
          shops: [
            shop(1, 1, { cashbackRate: 1 }),
            shop(2, 2, { cashbackRate: 9 }),
          ],
        },
      },
    );
    step(
      '026-brand-save-flag-reads-the-active-xtra-shops-of-the-programme-only',
      save(1, {
        commission_store: '3',
      }),
      {
        more: {
          shops: [
            shop(1, 1, { cashbackRate: 9 }),
            shop(2, 1, { cashbackRate: 9, active: false }),
            shop(3, 1, { cashbackRate: 9, source: 'synthetic_other_source' }),
            shop(4, 2, { cashbackRate: 9 }),
          ],
        },
      },
    );
    step(
      '027-refusal-on-a-raise-above-the-limit-is-409-and-nothing-is-written',
      save(1, {
        commission_store: '4',
      }),
      { switches: REFUSE },
    );
    step(
      '028-refusal-at-dry-run-saves-the-raise-and-flags-it-as-would-refuse',
      save(1, {
        commission_store: '4',
      }),
      { switches: REFUSE_DRY_RUN },
    );
    step(
      '029-refusal-on-a-rate-within-the-limit-is-saved',
      save(1, { commission_store: '3.5' }),
      {
        switches: REFUSE,
      },
    );
    step(
      '030-refusal-on-without-an-identity-still-reads-the-fee-and-refuses',
      save(1, {
        upsize_special_commission: '9',
      }),
      { switches: REFUSE, as: NO_IDENTITY },
    );
    step(
      '031-refusal-on-for-a-missing-programme-is-404',
      save(99, { commission_store: '4' }),
      {
        switches: REFUSE,
      },
    );
    step(
      '032-brand-save-member-rate-flag-with-no-fee-row-takes-the-30-percent-fallback',
      save(1, {
        commission_store: '4',
      }),
      { more: { fee: [] } },
    );

    step(
      '033-brand-save-of-a-programme-with-no-currency-cap-lookup-or-link',
      save(17, {
        tracking_link: 'https://involve.example.invalid/seventeen',
      }),
      {
        more: {
          offers: [
            without(
              offerRow(17, { ...LIVE, commission_store: 0 }),
              'currency',
              'max_cap',
              'lookup_value',
              'tracking_link',
              'commissions',
            ),
          ],
        },
      },
    );
    step(
      '034-brand-save-sends-a-lookup-with-the-tracking-link',
      save(1, {
        tracking_link: 'https://involve.example.invalid/one-lookup',
        lookup_value: '  synthetic-lookup-with-link  ',
      }),
    );
    step(
      '035-brand-save-sends-a-blank-lookup-with-the-tracking-link',
      save(1, {
        tracking_link: 'https://involve.example.invalid/one-blank-lookup',
        lookup_value: '   ',
      }),
    );
    step(
      '036-brand-save-writes-the-upsize-product-types',
      save(1, {
        upsize_product_types: JSON.stringify([
          { product_type: 'Synthetic Phones', commission_store: 2 },
        ]),
      }),
    );
    step(
      '037-refusal-on-with-percent-product-rows-checks-them-and-saves',
      save(1, {
        product_types: JSON.stringify([
          { product_type: 'Synthetic Phones', commission_store: 9 },
        ]),
        upsize_product_types: JSON.stringify([
          { product_type: 'Synthetic Phones', commission_store: 9 },
        ]),
      }),
      { switches: REFUSE },
    );

    step(
      '038-brand-save-of-a-programme-with-no-status-or-member-rate-moves-the-link',
      save(19, {
        tracking_link: 'https://involve.example.invalid/nineteen',
      }),
      {
        more: {
          offers: [without(offerRow(19, LIVE), 'status', 'commission_store')],
        },
      },
    );

    step(
      '039-refusal-on-keeps-a-stored-rate-already-above-the-limit',
      save(1, { commission_store: '4' }),
      {
        switches: REFUSE,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              offer_name: 'Synthetic Live One',
              commission_store: 4,
            }),
          ],
        },
      },
    );

    // --- "Partner allows cashback" -----------------------------------------------
    step(
      '040-brand-save-changes-the-cashback-answer-and-records-it',
      save(1, {
        cashback_allowed: 'false',
      }),
    );
    step(
      '041-brand-save-of-the-stored-cashback-answer-records-no-change',
      save(1, {
        cashback_allowed: 'true',
      }),
    );
    step(
      '042-brand-save-of-a-cashback-answer-without-an-identity-is-401',
      save(1, {
        cashback_allowed: 'false',
      }),
      { as: NO_IDENTITY },
    );
    step(
      '043-brand-save-answers-an-unanswered-programme',
      save(2, { cashback_allowed: 'true' }),
    );
    step(
      '044-brand-save-of-a-cashback-answer-for-a-missing-programme-is-404',
      save(99, {
        cashback_allowed: 'true',
      }),
    );

    step(
      '045-brand-save-changes-the-cashback-answer-of-a-programme-with-no-brand',
      save(1, {
        cashback_allowed: 'false',
      }),
      { more: { offers: [without(offerRow(1, LIVE), 'brand_id')] } },
    );
    step(
      '046-brand-save-of-a-programme-removed-after-its-read-answers-an-empty-body',
      save(1, {
        cashback_allowed: 'false',
      }),
      {
        around: async (go) => {
          const restore = hookPort(
            'offerSave',
            'programmeToEdit',
            'after',
            async (pgCtx) => {
              await pgCtx.pool.query(
                `DELETE FROM ${pgCtx.schema}.offers WHERE id = $1`,
                [id(1)],
              );
            },
          );
          try {
            await go();
          } finally {
            restore();
          }
        },
      },
    );

    // --- going live --------------------------------------------------------------
    step(
      '050-switch-on-puts-the-programme-live-and-marks-the-partner-available',
      save(3, { disabled: 'false' }),
    );
    step(
      '051-switch-on-without-a-member-rate-is-409',
      save(4, { disabled: 'false' }),
    );
    step(
      '052-switch-on-with-a-member-rate-sent-goes-live',
      save(4, {
        disabled: 'false',
        commission_store: '3',
      }),
    );
    step(
      '053-switch-on-without-a-rules-record-is-409',
      save(5, { disabled: 'false' }),
    );
    step(
      '054-switch-on-of-an-unanswered-programme-is-409',
      save(2, { disabled: 'false' }),
      {
        more: {
          offers: [
            without(
              offerRow(2, { ...LIVE, disabled: true }),
              'cashback_allowed',
            ),
          ],
        },
      },
    );
    step(
      '055-saving-a-pending-programme-on-approves-it',
      save(15, { offer_name_display: 'Synthetic Fifteen' }),
    );
    step(
      '056-saving-an-unanswered-pending-programme-on-is-409',
      save(2, { offer_name_display: 'X' }),
    );
    step(
      '057-saving-a-pending-programme-off-leaves-it-pending',
      save(15, { disabled: 'true' }),
    );

    step(
      '058-saving-an-unavailable-pending-programme-on-approves-it-and-fills-its-description',
      save(18, {
        offer_name_display: 'Synthetic Eighteen',
      }),
      {
        more: {
          offers: [
            offerRow(18, {
              ...LIVE,
              status: 'pending_review',
              partner_availability: 'unavailable',
              partner_description: 'Synthetic partner description',
            }),
          ],
          rules: [rules(18, 'allowed')],
        },
      },
    );
    step(
      '047-saving-a-pending-programme-on-keeps-its-own-description',
      save(18, {
        offer_name_display: 'Synthetic Eighteen',
      }),
      {
        more: {
          offers: [
            offerRow(18, {
              ...LIVE,
              status: 'pending_review',
              description: 'Synthetic own description',
              partner_description: 'Synthetic partner description',
            }),
          ],
          rules: [rules(18, 'allowed')],
        },
      },
    );
    step(
      '059-switch-on-with-a-cash-product-row-sent-takes-the-member-rate-from-it',
      save(4, {
        disabled: 'false',
        product_types: JSON.stringify([
          {
            product_type: 'Synthetic Phones',
            pay_in: 'cash',
            amount: 20,
            currency: 'THB',
          },
        ]),
      }),
    );

    // --- Top Brands ----------------------------------------------------------------
    step(
      '060-top-brand-on-adds-the-programme-to-both-lists-before-the-save',
      save(1, {
        extra_store: 'true',
      }),
      { more: { topBrands: [topBrands([11], [11])] } },
    );
    step(
      '061-top-brand-on-for-a-programme-in-both-lists-writes-no-list',
      save(1, {
        extra_store: 'true',
      }),
      { more: { topBrands: [topBrands([11, 1], [11, 1])] } },
    );
    step(
      '062-top-brand-on-when-the-lists-are-full-is-400-and-nothing-is-written',
      save(1, {
        extra_store: 'true',
      }),
      {
        more: {
          topBrands: [topBrands(Array.from({ length: 30 }, (_, i) => 100 + i))],
        },
      },
    );
    step(
      '063-top-brand-on-of-a-switched-off-programme-adds-it-while-it-stays-off',
      save(4, {
        extra_store: 'true',
      }),
    );
    step(
      '064-top-brand-on-of-an-unanswered-pending-programme-is-409-before-the-lists',
      save(2, {
        extra_store: 'true',
      }),
    );
    step(
      '065-top-brand-off-takes-it-out-of-the-lists-after-the-save',
      save(1, { extra_store: 'false' }),
    );
    step(
      '066-switch-off-takes-it-out-of-the-lists-after-the-save',
      save(1, { disabled: 'true' }),
    );

    // --- links, domains and the Shop now page -----------------------------------------
    step(
      '070-brand-save-moves-the-tracking-link-and-rebuilds-the-app-link',
      save(1, {
        tracking_link: 'https://involve.example.invalid/one-new',
        affiliate_network_id: ' involve_asia ',
        deeplink_store_id: ' synthetic_line_cps ',
      }),
    );
    step(
      '071-brand-save-of-an-accesstrade-link-on-another-partner-is-refused',
      save(1, {
        tracking_link: 'https://atrack.example.invalid/one',
      }),
    );
    step(
      '072-brand-save-of-an-accesstrade-link-on-an-accesstrade-programme',
      save(6, {
        tracking_link: 'https://atrack.example.invalid/six-new',
      }),
    );
    step(
      '073-brand-save-of-an-accesstrade-link-on-a-missing-programme-is-404',
      save(99, {
        tracking_link: 'https://atrack.example.invalid/none',
      }),
    );
    step(
      '074-brand-save-normalises-the-merchant-domains',
      save(1, {
        merchant_domains:
          ' WWW.Shop.Example.Invalid , shop.example.invalid\nother.example.invalid',
      }),
    );
    step(
      '075-brand-save-refuses-an-ip-as-a-merchant-domain',
      save(1, { merchant_domains: '10.0.0.1' }),
    );
    step(
      '076-brand-save-refuses-more-than-20-merchant-domains',
      save(1, {
        merchant_domains: Array.from(
          { length: 21 },
          (_, i) => `d${i}.example.invalid`,
        ).join(','),
      }),
    );
    step(
      '077-brand-save-stores-a-shop-now-page-on-a-merchant-domain',
      save(1, {
        shop_now_url: 'https://one.example.invalid/sale#top',
      }),
    );
    step(
      '078-brand-save-of-an-empty-shop-now-page-clears-it',
      save(1, { shop_now_url: '' }),
    );
    step(
      '079-brand-save-refuses-a-shop-now-page-with-aff-sub',
      save(1, {
        shop_now_url: 'https://one.example.invalid/sale?aff_sub=1',
      }),
    );
    step(
      '080-brand-save-refuses-a-shop-now-page-on-a-manual-programme',
      save(13, {
        shop_now_url: 'https://one.example.invalid/sale',
      }),
    );
    step(
      '081-brand-save-of-a-shop-now-page-for-a-missing-programme-is-404',
      save(99, {
        shop_now_url: 'https://one.example.invalid/sale',
      }),
    );

    step(
      '082-brand-save-refuses-a-public-suffix-as-a-merchant-domain',
      save(1, { merchant_domains: 'co.uk' }),
    );

    // --- products, the upsize event and the tracking terms ---------------------------
    step(
      '090-brand-save-writes-the-product-types-and-the-upsize-event',
      save(1, {
        product_types: JSON.stringify([
          { product_type: 'Synthetic Phones', commission_store: 2 },
        ]),
        all_product_types: 'false',
        upsize_start_date: '2026-11-20',
        upsize_end_date: '2026-11-22',
        upsize_start_time: '09:00',
        upsize_end_time: '21:00',
        upsize_special_commission: '3.4',
        upsize_max_cap: '50',
        upsize_max_cap_currency: 'THB',
        upsize_all_product_types: 'true',
      }),
    );
    step(
      '091-brand-save-writes-the-tracking-terms',
      save(1, {
        tracking_period_mode: 'manual',
        tracking_mode: 'manual',
        confirm_mode: 'auto',
        tracking_days: '45',
        confirm_days: '90',
        flow_type: 'two_step',
      }),
    );
    step(
      '092-brand-save-refuses-a-tracking-day-count-that-is-not-a-whole-number',
      save(1, {
        tracking_days: '4.5',
      }),
    );
    step(
      '093-brand-save-stores-a-policy-category-as-sent',
      save(1, {
        policy_category_id: fixedId(3, 1).toHexString(),
      }),
    );

    // --- the caps' currency ------------------------------------------------------------
    step(
      '100-cap-currency-guard-on-refuses-a-new-cap-in-the-old-currency',
      save(8, { max_cap: '150' }),
      {
        switches: GUARD,
      },
    );
    step(
      '101-cap-currency-guard-off-saves-the-cap-and-clears-the-record',
      save(8, { max_cap: '150' }),
    );
    step(
      '102-cap-currency-guard-at-dry-run-saves-and-warns',
      save(8, { max_cap: '150' }),
      {
        switches: GUARD_DRY_RUN,
      },
    );
    step(
      '103-cap-currency-caps-turned-off-clear-the-record',
      save(8, {
        max_cap: '0',
        upsize_max_cap: '0',
        upsize_max_cap_currency: 'THB',
      }),
      { switches: GUARD },
    );
    step(
      '104-cap-currency-guard-on-for-a-missing-programme-is-404',
      save(99, { max_cap: '150' }),
      {
        switches: GUARD,
      },
    );
    step(
      '109-cap-currency-guard-on-refuses-before-top-brands-is-changed',
      save(8, {
        max_cap: '150',
        extra_store: 'true',
      }),
      { switches: GUARD, more: { topBrands: [topBrands([11], [11])] } },
    );
    step(
      '105-upsize-cap-in-another-currency-is-refused',
      save(1, {
        upsize_max_cap: '50',
        upsize_max_cap_currency: 'USD',
      }),
    );
    step(
      '106-upsize-cap-without-a-currency-is-refused',
      save(1, { upsize_max_cap: '50' }),
    );
    step(
      '107-upsize-cap-in-usd-on-a-programme-in-another-currency',
      save(14, {
        upsize_max_cap: '50',
        upsize_max_cap_currency: 'USD',
      }),
    );
    step(
      '108-upsize-cap-currency-for-a-missing-programme-is-404',
      save(99, {
        upsize_max_cap: '50',
        upsize_max_cap_currency: 'THB',
      }),
    );

    // --- the Manual fee switch ---------------------------------------------------------
    step(
      '110-manual-fee-on-a-save-of-the-fee-mode-is-written-as-before',
      save(1, { fee_mode: 'manual' }),
      {
        switches: MANUAL_FEE,
      },
    );

    // --- images (the legacy write stores them through the image store) ---------------------
    step(
      '115-brand-save-with-a-logo-replaces-the-logo-images',
      saveWithImages(1, { offer_name_display: 'Synthetic With Logo' }, [
        { field: 'logo_desktop', name: 'logo.png' },
      ]),
    );
    step(
      '116-brand-save-with-a-banner-replaces-the-banner-images',
      saveWithImages(1, {}, [{ field: 'banner', name: 'banner.png' }]),
      {
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              logo: 'https://media.example.invalid/brands/old-logo.png',
              logo_desktop: 'https://media.example.invalid/brands/old-logo.png',
              banner:
                'https://media.example.invalid/brand_banners/old-banner.png',
              banner_mobile:
                'https://media.example.invalid/brand_banners/old-banner.png',
            }),
          ],
        },
      },
    );

    step(
      '117-brand-save-with-a-mobile-logo-a-mobile-banner-and-a-circle-logo',
      saveWithImages(1, {}, [
        { field: 'logo_mobile', name: 'logo-mobile.png' },
        { field: 'banner_mobile', name: 'banner-mobile.png' },
        { field: 'logo_circle', name: 'logo-circle.png' },
      ]),
    );
    step(
      '118-brand-save-with-a-circle-logo-only-replaces-the-stored-circle-as-the-banner',
      saveWithImages(1, {}, [
        { field: 'logo_circle', name: 'logo-circle.png' },
      ]),
      {
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              logo_circle:
                'https://media.example.invalid/brands/old-circle.png',
            }),
          ],
        },
      },
    );
    step(
      '119-brand-save-clears-a-circle-logo-that-is-the-cover',
      save(1, { offer_name_display: 'Synthetic Cover' }),
      {
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              banner: 'https://media.example.invalid/brand-banners/cover.png',
              logo_circle:
                'https://media.example.invalid/brand-banners/cover.png',
            }),
          ],
        },
      },
    );

    // --- store failures, each alone ---------------------------------------------------------
    step(
      '120-brand-save-programme-history-read-fails-answers-500',
      save(1, { offer_name_display: 'X' }),
      {
        around: failing('offerSave', 'programmeHistoryFields', 1),
      },
    );
    step(
      '121-brand-save-programme-read-fails-answers-500',
      save(1, { offer_name_display: 'X' }),
      {
        around: failing('offerSave', 'programmeToEdit', 1),
      },
    );
    step(
      '122-brand-save-write-fails-answers-500',
      save(1, { offer_name_display: 'X' }),
      {
        around: failing('offerSave', 'editProgramme', 1),
      },
    );
    step(
      '123-brand-save-terms-version-fails-is-logged-and-the-save-stands',
      save(1, { max_cap: '150' }),
      {
        around: failing('offerSave', 'addOfferTermsVersion', 1),
      },
    );
    step(
      '124-brand-save-top-brands-add-fails-before-the-write-answers-500',
      save(1, { extra_store: 'true' }),
      {
        more: { topBrands: [topBrands([11], [11])] },
        around: failing('topBrands', 'syncOfferTopBrandMembership', 1),
      },
    );
    step(
      '125-brand-save-top-brands-removal-fails-after-the-write-answers-500',
      save(1, { disabled: 'true' }),
      {
        around: failing('topBrands', 'syncOfferTopBrandMembership', 1),
      },
    );
    step(
      '126-brand-save-programme-row-fails-after-the-write-answers-500',
      save(1, { custom_terms: 'Y' }),
      {
        around: failing('adminActivity', 'insertChange', 1),
      },
    );
    step(
      '127-brand-save-cashback-row-fails-after-the-write-answers-500',
      save(1, { cashback_allowed: 'false' }),
      {
        around: failing('adminActivity', 'insertChange', 1),
      },
    );
    step(
      '128-brand-save-member-rate-flag-fails-after-the-write-answers-500',
      save(1, { commission_store: '4' }),
      {
        around: failing('adminActivity', 'insertChange', 1),
      },
    );
    step(
      '129-brand-save-fee-read-fails-answers-500',
      save(1, { commission_store: '4' }),
      {
        around: failing('offerReview', 'feeStructure', 1),
      },
    );
    step(
      '130-brand-save-shop-read-fails-after-the-write-answers-500',
      save(1, { commission_store: '4' }),
      {
        around: failing('offerReview', 'activeXtraShops', 1),
      },
    );
    step(
      '131-brand-save-a-media-store-misconfiguration-answers-a-plain-500',
      save(1, { offer_name_display: 'X' }),
      {
        around: throwing(
          'offerSave',
          'editProgramme',
          1,
          new Error(
            "PolicyMediaWriteCommand validation failed: folder: `synthetic` is not a valid enum value for path 'folder'",
          ),
        ),
      },
    );
    step(
      '133-brand-save-a-non-error-thrown-in-the-write-is-reported-as-text',
      save(1, { offer_name_display: 'X' }),
      {
        around: throwing(
          'offerSave',
          'editProgramme',
          1,
          'synthetic failure text',
        ),
      },
    );
    step(
      '134-brand-save-terms-version-fails-with-a-non-error-and-is-logged',
      save(1, { max_cap: '150' }),
      {
        around: throwing(
          'offerSave',
          'addOfferTermsVersion',
          1,
          'synthetic failure text',
        ),
      },
    );
    step(
      '132-brand-save-rules-read-fails-answers-500',
      save(3, { disabled: 'false' }),
      {
        around: failing('programmeRules', 'latest', 1),
      },
    );

    // =========================================================================
    // PATCH /admin/update-offer/:id, the enforced world (a ready switch row)
    // =========================================================================
    step(
      '200-enforced-brand-save-runs-in-one-transaction',
      save(1, {
        offer_name_display: 'Synthetic Enforced Name',
        custom_terms: 'Synthetic enforced terms',
      }),
      ENFORCED,
    );
    step(
      '201-enforced-brand-save-of-rates-and-caps-records-the-version-in-the-transaction',
      save(1, {
        commission_store: '2.5',
        max_cap: '150',
      }),
      ENFORCED,
    );
    step(
      '202-enforced-brand-save-of-a-member-rate-above-the-limit-is-flagged-after-the-commit',
      save(1, {
        commission_store: '4',
      }),
      ENFORCED,
    );
    step(
      '203-enforced-brand-save-changes-the-cashback-answer',
      save(1, { cashback_allowed: 'false' }),
      ENFORCED,
    );
    step(
      '204-enforced-switch-on-puts-the-programme-live',
      save(3, { disabled: 'false' }),
      ENFORCED,
    );
    step(
      '205-enforced-switch-on-without-a-member-rate-is-409',
      save(4, { disabled: 'false' }),
      ENFORCED,
    );
    step(
      '206-enforced-top-brand-on-adds-the-programme-before-the-transaction',
      save(1, { extra_store: 'true' }),
      {
        ...ENFORCED,
        more: { topBrands: [topBrands([11], [11])] },
      },
    );
    step(
      '207-enforced-switch-off-takes-it-out-of-the-lists-after-the-commit',
      save(1, { disabled: 'true' }),
      ENFORCED,
    );
    step(
      '208-enforced-brand-save-moves-the-tracking-link',
      save(1, {
        tracking_link: 'https://involve.example.invalid/one-enforced',
      }),
      ENFORCED,
    );
    step(
      '209-enforced-brand-save-of-a-missing-programme-is-404',
      save(99, { offer_name_display: 'X' }),
      ENFORCED,
    );
    step(
      '210-enforced-brand-save-without-an-identity-writes-no-programme-row',
      save(1, {
        custom_terms: 'Synthetic enforced terms with no identity',
      }),
      { ...ENFORCED, as: NO_IDENTITY },
    );
    step(
      '211-enforced-cap-currency-guard-off-saves-and-clears-the-record',
      save(8, { max_cap: '150' }),
      ENFORCED,
    );
    step(
      '212-enforced-brand-save-of-an-unknown-policy-category-is-refused',
      save(1, {
        policy_category_id: fixedId(3, 1).toHexString(),
      }),
      ENFORCED,
    );
    step(
      '213-enforced-brand-save-write-fails-and-the-transaction-is-aborted',
      save(1, { offer_name_display: 'X' }),
      {
        ...ENFORCED,
        around: failing('offerSave', 'editProgramme', 1),
      },
    );
    step(
      '214-enforced-brand-save-terms-version-fails-and-the-transaction-is-aborted',
      save(1, { max_cap: '150' }),
      {
        ...ENFORCED,
        around: failing('offerSave', 'addOfferTermsVersion', 1),
      },
    );
    step(
      '215-enforced-brand-save-programme-row-fails-and-the-transaction-is-aborted',
      save(1, { custom_terms: 'Y' }),
      {
        ...ENFORCED,
        around: failing('adminActivity', 'insertRequiredChange', 1),
      },
    );
    step(
      '216-enforced-brand-save-programme-history-read-fails-and-the-transaction-is-aborted',
      save(1, {
        custom_terms: 'Y',
      }),
      { ...ENFORCED, around: failing('offerSave', 'programmeToEdit', 1) },
    );
    step(
      '217-enforced-brand-save-cashback-row-fails-after-the-commit-answers-500',
      save(1, { cashback_allowed: 'false' }),
      {
        ...ENFORCED,
        around: failing('adminActivity', 'insertChange', 1),
      },
    );
    step(
      '218-enforced-brand-save-a-media-store-misconfiguration-answers-a-plain-500',
      save(1, { offer_name_display: 'X' }),
      {
        ...ENFORCED,
        around: throwing(
          'offerSave',
          'editProgramme',
          1,
          new Error(
            "PolicyMediaWriteCommand validation failed: folder: `synthetic` is not a valid enum value for path 'folder'",
          ),
        ),
      },
    );
    // Images in the enforced world: the durable upload of the policy module
    // (journal, upload, one transaction for the programme), then the cleanup of
    // the images it replaced.
    step(
      '230-enforced-brand-save-with-a-logo-stores-it-through-the-durable-upload',
      saveWithImages(
        1,
        {
          offer_name_display: 'Synthetic Enforced Logo',
        },
        [{ field: 'logo_desktop', name: 'logo.png' }],
      ),
      ENFORCED,
    );
    step(
      '231-enforced-brand-save-with-a-banner-leaves-the-old-banner-cleanup-pending',
      saveWithImages(1, {}, [{ field: 'banner', name: 'banner.png' }]),
      {
        ...ENFORCED,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              banner:
                'https://media.example.invalid/brand_banners/old-banner.png',
              banner_mobile:
                'https://media.example.invalid/brand_banners/old-banner.png',
            }),
          ],
        },
      },
    );
    step(
      '232-enforced-brand-save-with-images-of-a-missing-programme-is-404',
      saveWithImages(99, {}, [{ field: 'logo_desktop', name: 'logo.png' }]),
      ENFORCED,
    );
    step(
      '233-enforced-image-cleanup-fails-answers-503-and-the-save-stands',
      saveWithImages(1, {}, [{ field: 'logo_desktop', name: 'logo.png' }]),
      {
        ...ENFORCED,
        around: async (go) => {
          const spy = jest
            .spyOn(PolicyMediaCleanupService.prototype, 'processRequest')
            .mockRejectedValueOnce(new Error('cleanup stand-in refused'));
          try {
            await go();
          } finally {
            spy.mockRestore();
          }
        },
      },
    );
    step(
      '234-enforced-image-cleanup-still-pending-marks-the-answer',
      saveWithImages(1, {}, [{ field: 'logo_desktop', name: 'logo.png' }]),
      {
        ...ENFORCED,
        around: async (go) => {
          const spy = jest
            .spyOn(PolicyMediaCleanupService.prototype, 'processRequest')
            .mockResolvedValueOnce({ deleted: 0, pending: 1 } as never);
          try {
            await go();
          } finally {
            spy.mockRestore();
          }
        },
      },
    );
    step(
      '235-enforced-image-save-of-a-programme-removed-before-the-commit-is-404',
      saveWithImages(1, {}, [{ field: 'logo_desktop', name: 'logo.png' }]),
      {
        ...ENFORCED,
        around: async (go) => {
          const restore = hookPort(
            'offerSave',
            'programmeInRun',
            'before',
            async (pgCtx) => {
              await pgCtx.pool.query(
                `DELETE FROM ${pgCtx.schema}.offers WHERE id = $1`,
                [id(1)],
              );
            },
          );
          try {
            await go();
          } finally {
            restore();
          }
        },
      },
    );
    step(
      '240-enforced-brand-save-writes-every-field',
      save(1, {
        offer_name_display: 'Synthetic Every Field',
        lookup_value: '  synthetic-every-field  ',
        offer_display_tags: JSON.stringify(['new']),
        competitor_rates: JSON.stringify([
          {
            platform: 'magpie',
            net_rate_percent: 1.5,
            as_of: '2026-11-01',
            caveat: 'none',
          },
        ]),
        merchant_domains: 'every.example.invalid',
        shop_now_url: 'https://every.example.invalid/sale',
        affiliate_network_id: 'involve_asia',
        deeplink_store_id: 'synthetic_line_cps',
        product_types: JSON.stringify([
          { product_type: 'Synthetic Phones', commission_store: 2 },
        ]),
        all_product_types: 'false',
        upsize_product_types: JSON.stringify([
          { product_type: 'Synthetic Phones', commission_store: 2 },
        ]),
        tracking_period_mode: 'manual',
        tracking_mode: 'manual',
        confirm_mode: 'manual',
        tracking_days: '40',
        confirm_days: '80',
        flow_type: 'two_step',
        tracking_subtitle: 'Synthetic tracking subtitle',
        confirm_subtitle: 'Synthetic confirm subtitle',
        custom_terms: 'Synthetic custom terms',
        note_to_user: 'Synthetic note',
        brand_color: '#123abc',
      }),
      ENFORCED,
    );
    step(
      '241-enforced-brand-save-clears-a-circle-logo-that-is-the-cover',
      save(1, { offer_name_display: 'Synthetic Cover' }),
      {
        ...ENFORCED,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              banner_mobile:
                'https://media.example.invalid/brand-banners/cover.png',
              logo_circle:
                'https://media.example.invalid/brand-banners/cover.png',
            }),
          ],
        },
      },
    );
    step(
      '242-enforced-image-save-over-stored-image-assets-journals-each-replaced-image',
      saveWithImages(1, {}, [
        { field: 'logo_desktop', name: 'logo.png' },
        { field: 'banner', name: 'banner.png' },
      ]),
      {
        ...ENFORCED,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              logo: 'https://media.example.invalid/brands/old-logo.png',
              logo_desktop: 'https://media.example.invalid/brands/old-logo.png',
              logo_mobile:
                'https://media.example.invalid/brands/old-logo-mobile.png',
              logo_asset: {
                url: 'https://media.example.invalid/brands/old-logo.png',
                provider: 'r2',
              },
              banner:
                'https://media.example.invalid/brand-banners/old-banner.png',
              banner_mobile:
                'https://media.example.invalid/brand-banners/old-banner.png',
              logo_circle:
                'https://media.example.invalid/brand-banners/old-banner.png',
              banner_asset: {
                url: 'https://media.example.invalid/brand-banners/old-banner.png',
                provider: 'r2',
              },
            }),
          ],
        },
      },
    );
    step(
      '243-enforced-image-save-above-the-limit-with-cleanup-pending-flags-the-plain-answer',
      saveWithImages(
        1,
        {
          commission_store: '4',
        },
        [{ field: 'logo_desktop', name: 'logo.png' }],
      ),
      {
        ...ENFORCED,
        around: async (go) => {
          const spy = jest
            .spyOn(PolicyMediaCleanupService.prototype, 'processRequest')
            .mockResolvedValueOnce({ deleted: 0, pending: 1 } as never);
          try {
            await go();
          } finally {
            spy.mockRestore();
          }
        },
      },
    );
    step(
      '244-enforced-image-save-with-a-custom-policy-category',
      saveWithImages(
        1,
        {
          policy_category_id: 'custom',
        },
        [{ field: 'logo_desktop', name: 'logo.png' }],
      ),
      ENFORCED,
    );
    step(
      '245-enforced-brand-save-with-a-custom-policy-category',
      save(1, { policy_category_id: 'custom' }),
      ENFORCED,
    );
    step(
      '246-enforced-brand-save-clearing-the-policy-category',
      save(1, { policy_category_id: '' }),
      {
        ...ENFORCED,
        more: {
          offers: [offerRow(1, { ...LIVE, policy_category_id: 'custom' })],
        },
      },
    );
    step(
      '247-enforced-image-save-of-a-programme-with-no-usable-name-takes-an-id-slug',
      saveWithImages(16, {}, [{ field: 'logo_desktop', name: 'logo.png' }]),
      {
        ...ENFORCED,
        more: {
          offers: [
            without(
              offerRow(16, { ...LIVE, offer_name: '!!!' }),
              'lookup_value',
            ),
          ],
        },
      },
    );
    step(
      '248-enforced-custom-policy-category-of-a-programme-removed-after-its-read-is-404',
      save(1, {
        policy_category_id: 'custom',
      }),
      {
        ...ENFORCED,
        around: async (go) => {
          const restore = hookPort(
            'offerSave',
            'programmeCategories',
            'before',
            async (pgCtx) => {
              await pgCtx.pool.query(
                `DELETE FROM ${pgCtx.schema}.offers WHERE id = $1`,
                [id(1)],
              );
            },
          );
          try {
            await go();
          } finally {
            restore();
          }
        },
      },
    );
    step(
      '249-enforced-image-save-with-a-category-of-a-programme-removed-after-its-read-is-404',
      saveWithImages(
        1,
        {
          policy_category_id: 'custom',
        },
        [{ field: 'logo_desktop', name: 'logo.png' }],
      ),
      {
        ...ENFORCED,
        around: async (go) => {
          const restore = hookPort(
            'offerSave',
            'programmeCategories',
            'before',
            async (pgCtx) => {
              await pgCtx.pool.query(
                `DELETE FROM ${pgCtx.schema}.offers WHERE id = $1`,
                [id(1)],
              );
            },
          );
          try {
            await go();
          } finally {
            restore();
          }
        },
      },
    );
    step(
      '250-enforced-brand-save-with-a-blank-lookup-keeps-the-stored-one',
      save(1, { lookup_value: '   ' }),
      ENFORCED,
    );
    step(
      '251-enforced-brand-save-of-a-programme-with-no-member-rate-or-cap',
      save(17, {
        offer_name_display: 'Synthetic Seventeen',
      }),
      {
        ...ENFORCED,
        more: {
          offers: [without(offerRow(17, LIVE), 'commission_store', 'max_cap')],
        },
      },
    );
    step(
      '252-enforced-image-save-of-a-programme-with-an-empty-mobile-banner',
      saveWithImages(1, {}, [{ field: 'banner', name: 'banner.png' }]),
      {
        ...ENFORCED,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              banner:
                'https://media.example.invalid/brand-banners/old-banner.png',
              banner_mobile: '',
            }),
          ],
        },
      },
    );
    // A custom category stores the key of the active category the programme's
    // own raw category names (row 11 names none), read inside the transaction.
    step(
      '253-enforced-image-save-with-a-custom-category-stores-the-programmes-category-key',
      saveWithImages(
        1,
        {
          policy_category_id: 'custom',
        },
        [{ field: 'logo_desktop', name: 'logo.png' }],
      ),
      {
        ...ENFORCED,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              offer_name: 'Synthetic Live One',
              categories: 'Synthetic  Fashion',
            }),
          ],
          categories: [ACTIVE_CATEGORY],
        },
      },
    );
    step(
      '254-enforced-brand-save-with-a-custom-category-stores-the-programmes-category-key',
      save(1, {
        policy_category_id: 'custom',
      }),
      {
        ...ENFORCED,
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              offer_name: 'Synthetic Live One',
              categories: 'Synthetic  Fashion',
            }),
          ],
          categories: [ACTIVE_CATEGORY],
        },
      },
    );
    step(
      '299-not-ready-brand-save-is-503',
      save(1, { offer_name_display: 'X' }),
      NOT_READY,
    );

    // =========================================================================
    // PATCH /admin/offer/:id/upsize
    // =========================================================================
    const EVENT = {
      upsize_start_date: '2026-11-20',
      upsize_end_date: '2026-11-22',
      upsize_special_commission: 3.2,
      upsize_max_cap: 50,
      upsize_max_cap_currency: 'THB',
    };
    step('300-viewer-is-refused-the-upsize-save', upsize(1, EVENT), {
      as: VIEWER,
    });
    step(
      '301-custom-role-without-brands-manage-is-refused-the-upsize-save',
      upsize(1, EVENT),
      {
        as: CUSTOM(['brands:view']),
      },
    );
    step(
      '302-support-saves-an-upsize-event-and-it-is-recorded',
      upsize(1, EVENT),
      { as: SUPPORT },
    );
    step(
      '303-upsize-save-refuses-a-field-outside-the-event',
      upsize(1, { ...EVENT, commission_store: 9 }),
    );
    step(
      '304-upsize-save-refuses-a-cap-in-another-currency',
      upsize(1, { ...EVENT, upsize_max_cap_currency: 'USD' }),
    );
    step(
      '305-upsize-save-refuses-a-cap-without-a-currency',
      upsize(1, { upsize_max_cap: 50 }),
    );
    step(
      '306-upsize-save-refuses-a-negative-cap',
      upsize(1, { upsize_max_cap: -5, upsize_max_cap_currency: 'THB' }),
    );
    step(
      '307-upsize-save-removes-the-event',
      upsize(1, {
        upsize_start_date: '',
        upsize_end_date: '',
        upsize_special_commission: '',
        upsize_max_cap: '',
      }),
      {
        more: {
          offers: [
            offerRow(1, {
              ...LIVE,
              offer_name: 'Synthetic Live One',
              upsize_start_date: '2026-11-10',
              upsize_end_date: '2026-11-12',
              upsize_special_commission: 3.2,
              upsize_max_cap: 50,
            }),
          ],
        },
      },
    );
    step(
      '308-upsize-save-above-the-limit-is-saved-and-flagged',
      upsize(1, { upsize_special_commission: 9 }),
    );
    step(
      '309-upsize-save-above-the-limit-with-the-refusal-on-is-409',
      upsize(1, { upsize_special_commission: 9 }),
      {
        switches: REFUSE,
      },
    );
    step(
      '310-upsize-save-without-an-identity-records-no-row',
      upsize(1, EVENT),
      { as: { ...SUPPORT, ...NO_IDENTITY } },
    );
    step(
      '311-country-team-is-refused-an-upsize-outside-its-markets',
      upsize(7, EVENT),
      { as: THAILAND },
    );
    step(
      '312-upsize-save-of-a-missing-programme-is-404',
      upsize(99, { upsize_special_commission: 3 }),
    );
    step(
      '313-enforced-upsize-save-runs-in-one-transaction',
      upsize(1, EVENT),
      ENFORCED,
    );
    step('314-not-ready-upsize-save-is-503', upsize(1, EVENT), NOT_READY);

    // =========================================================================
    // PATCH /admin/offer/:id/tracking
    // =========================================================================
    step(
      '400-support-is-refused-the-tracking-save',
      tracking(1, {
        tracking_link: 'https://involve.example.invalid/x',
      }),
      { as: SUPPORT },
    );
    step('401-tracking-save-with-neither-field-is-400', tracking(1, {}));
    step(
      '402-tracking-save-refuses-an-http-link',
      tracking(1, { tracking_link: 'http://involve.example.invalid/x' }),
    );
    step(
      '403-tracking-save-refuses-21-domains',
      tracking(1, {
        merchant_domains: Array.from(
          { length: 21 },
          (_, i) => `d${i}.example.invalid`,
        ),
      }),
    );
    step(
      '404-tracking-save-moves-the-link',
      tracking(1, {
        tracking_link: 'https://involve.example.invalid/one-moved',
      }),
      {
        as: APPROVER,
      },
    );
    step(
      '405-tracking-save-sets-the-domains',
      tracking(1, {
        merchant_domains: ['Shop.Example.Invalid', 'www.shop.example.invalid'],
      }),
    );
    step(
      '406-tracking-save-of-an-accesstrade-link-on-another-partner-is-refused',
      tracking(1, {
        tracking_link: 'https://atrack.example.invalid/one',
      }),
    );
    step(
      '407-tracking-save-refuses-a-link-to-an-internal-host',
      tracking(1, {
        tracking_link: 'https://shop.internal/one',
      }),
    );
    step(
      '408-country-team-is-refused-a-tracking-save-outside-its-markets',
      tracking(7, {
        tracking_link: 'https://involve.example.invalid/x',
      }),
      { as: THAILAND },
    );
    step(
      '409-tracking-save-of-a-missing-programme-is-404',
      tracking(99, {
        tracking_link: 'https://involve.example.invalid/x',
      }),
    );
    step(
      '410-enforced-tracking-save-runs-in-one-transaction',
      tracking(1, {
        tracking_link: 'https://involve.example.invalid/one-moved',
      }),
      ENFORCED,
    );
    step(
      '411-not-ready-tracking-save-is-503',
      tracking(1, {
        tracking_link: 'https://involve.example.invalid/x',
      }),
      NOT_READY,
    );

    // =========================================================================
    // PATCH /admin/offer/:id/partner-currency
    // =========================================================================
    const ACCEPT = { currency: 'VND', max_cap: 5, upsize_max_cap: 2 };
    step('500-approver-is-refused-the-partner-currency', accept(9, ACCEPT), {
      as: APPROVER,
      switches: GUARD,
    });
    step(
      '501-partner-currency-refuses-a-four-letter-code',
      accept(9, { ...ACCEPT, currency: 'VNDX' }),
      {
        switches: GUARD,
      },
    );
    step(
      '502-partner-currency-refuses-a-cap-that-is-not-a-number',
      accept(9, { ...ACCEPT, max_cap: 'five' }),
      {
        switches: GUARD,
      },
    );
    step(
      '503-partner-currency-of-a-bad-id-is-400',
      accept('not-an-id', ACCEPT),
      { switches: GUARD },
    );
    step(
      '504-partner-currency-of-a-missing-programme-is-404',
      accept(99, ACCEPT),
      { switches: GUARD },
    );
    step(
      '505-country-team-is-refused-a-partner-currency-outside-its-markets',
      accept(7, ACCEPT),
      {
        as: THAILAND,
        switches: GUARD,
      },
    );
    step('506-partner-currency-with-the-guard-off-is-409', accept(9, ACCEPT));
    step(
      '507-partner-currency-with-the-guard-at-dry-run-is-409',
      accept(9, ACCEPT),
      { switches: GUARD_DRY_RUN },
    );
    step(
      '508-partner-currency-of-a-programme-holding-none-is-409',
      accept(1, ACCEPT),
      { switches: GUARD },
    );
    step(
      '509-partner-currency-of-another-currency-than-the-held-one-is-409',
      accept(9, { ...ACCEPT, currency: 'IDR' }),
      {
        switches: GUARD,
      },
    );
    step(
      '510-partner-currency-without-a-cap-the-programme-has-is-400',
      accept(9, { currency: 'VND', upsize_max_cap: 2 }),
      {
        switches: GUARD,
      },
    );
    step(
      '511-partner-currency-refuses-a-negative-cap',
      accept(9, { ...ACCEPT, max_cap: -1 }),
      { switches: GUARD },
    );
    step(
      '512-partner-currency-refuses-a-cap-with-three-decimals',
      accept(9, { ...ACCEPT, max_cap: 1.234 }),
      {
        switches: GUARD,
      },
    );
    step(
      '513-partner-currency-saves-the-currency-and-the-caps-and-clears-the-record',
      accept(9, ACCEPT),
      {
        switches: GUARD,
      },
    );
    step(
      '514-partner-currency-turns-both-caps-off-sent-in-lower-case',
      accept(9, { currency: 'vnd', max_cap: 0, upsize_max_cap: 0 }),
      {
        switches: GUARD,
      },
    );
    step(
      '515-partner-currency-of-a-programme-with-no-upsize-cap',
      accept(10, { currency: 'VND', max_cap: 3 }),
      {
        switches: GUARD,
      },
    );
    step('516-country-team-accepts-in-its-market', accept(9, ACCEPT), {
      as: THAILAND,
      switches: GUARD,
    });
    // Each clause of the write's filter, changed by another writer after the read.
    step(
      '517-partner-currency-loses-to-a-currency-saved-after-the-read',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: changedAfterTheRead(9, { currency: 'USD' }),
      },
    );
    step(
      '518-partner-currency-loses-to-a-max-cap-saved-after-the-read',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: changedAfterTheRead(9, { max_cap: 101 }),
      },
    );
    step(
      '519-partner-currency-loses-to-an-upsize-cap-saved-after-the-read',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: changedAfterTheRead(9, { upsize_max_cap: 21 }),
      },
    );
    step(
      '520-partner-currency-loses-to-another-held-currency-after-the-read',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: changedAfterTheRead(9, {
          'partner_currency_held.currency': 'IDR',
        }),
      },
    );
    step(
      '521-partner-currency-loses-to-another-kept-currency-after-the-read',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: changedAfterTheRead(9, { 'partner_currency_held.kept': 'SGD' }),
      },
    );
    step(
      '522-partner-currency-of-a-programme-removed-after-the-read-is-409',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: async (go) => {
          const restore = hookPort(
            'offerSave',
            'programmeToAccept',
            'after',
            async (pgCtx) => {
              await pgCtx.pool.query(
                `DELETE FROM ${pgCtx.schema}.offers WHERE id = $1`,
                [id(9)],
              );
            },
          );
          try {
            await go();
          } finally {
            restore();
          }
        },
      },
    );
    step('523-partner-currency-read-fails-answers-500', accept(9, ACCEPT), {
      switches: GUARD,
      around: failing('offerSave', 'programmeToAccept', 1),
    });
    step('524-partner-currency-write-fails-answers-500', accept(9, ACCEPT), {
      switches: GUARD,
      around: failing('offerSave', 'acceptPartnerCurrency', 1),
    });
    step(
      '525-partner-currency-terms-version-fails-is-logged-and-the-accept-stands',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: failing('offerSave', 'addOfferTermsVersion', 1),
      },
    );
    step(
      '526-partner-currency-activity-row-fails-after-the-write-answers-500',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        around: failing('adminActivity', 'insertChange', 1),
      },
    );
    step(
      '532-partner-currency-of-a-programme-with-no-brand',
      accept(9, ACCEPT),
      {
        switches: GUARD,
        more: { offers: [without(offerRow(9, HELD), 'brand_id')] },
      },
    );
    step(
      '527-enforced-partner-currency-saves-in-one-transaction',
      accept(9, ACCEPT),
      { ...ENFORCED, switches: GUARD },
    );
    step(
      '528-enforced-partner-currency-loses-to-a-max-cap-saved-after-the-read',
      accept(9, ACCEPT),
      {
        ...ENFORCED,
        switches: GUARD,
        around: changedAfterTheRead(9, { max_cap: 101 }),
      },
    );
    step(
      '529-enforced-partner-currency-terms-version-fails-and-the-transaction-is-aborted',
      accept(9, ACCEPT),
      {
        ...ENFORCED,
        switches: GUARD,
        around: failing('offerSave', 'addOfferTermsVersion', 1),
      },
    );
    step(
      '530-enforced-partner-currency-activity-row-fails-and-the-transaction-is-aborted',
      accept(9, ACCEPT),
      {
        ...ENFORCED,
        switches: GUARD,
        around: failing('adminActivity', 'insertRequiredChange', 1),
      },
    );
    step('531-not-ready-partner-currency-is-503', accept(9, ACCEPT), {
      ...NOT_READY,
      switches: GUARD,
    });
  },
);
