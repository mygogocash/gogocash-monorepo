import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Types } from 'mongoose';
import { PARTNER_TRACKING_HOSTS } from '@gogocash/contracts';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  type AdminF7PgContext,
} from 'src/admin/admin-f7-pg.kit';
import { insertAdminF7OfferRow } from 'src/admin/admin-f7-offers.kit';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import {
  RECORDING_ADMIN,
  fixedId,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import { BrandMatchController } from './brand-match.controller';
import { BrandMatchPort } from './brand-match.port';
import { PostgresBrandMatchAdapter } from './brand-match.postgres.adapter';
import { BrandMatchService } from './brand-match.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const ROUTE = '/admin/brand-match';
const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const offerId = (n: number) => fixedId(1, n);
const brandId = (n: number) => fixedId(2, n);

const post = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: ROUTE,
  body,
});
const match = (partner: string, campaign: string, more: Row = {}) =>
  post({ partner, campaign_id: campaign, ...more });

const caller: Row = structuredClone(RECORDING_ADMIN);

/** One partner row: a campaign Find returned, or a programme of a brand. */
function offer(n: number, row: Row): Row {
  return {
    _id: offerId(n),
    merchant_id: n,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

function brand(n: number, name: string, row: Row = {}): Row {
  return {
    _id: brandId(n),
    brand_name: name,
    brand_slug: `synthetic-brand-${n}`,
    description: '',
    disabled: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const SWITCHED_OFF = {
  reason: 'Paused for a synthetic review',
  by_id: 'seed-admin',
  by: 'seed-admin@example.invalid',
  at: SEEDED_AT,
  offer_ids: [],
};

/**
 * A programme of one of our brands. Its websites come from `merchant_domains`,
 * else from `preview_url`.
 */
function programme(
  n: number,
  brand_id: number,
  source: string | undefined,
  row: Row,
): Row {
  return offer(n, {
    ...(source ? { source } : {}),
    offer_id: 9000 + n,
    brand_id: brandId(brand_id),
    offer_name: `Synthetic Programme ${n}`,
    ...row,
  });
}

/** The campaigns Find returned: no `brand_id`, unless the step needs one. */
const CAMPAIGNS: Row[] = [
  // Decoy: the same numeric id under another partner.
  offer(2, {
    source: 'accesstrade',
    offer_id: 7101,
    offer_name: 'Synthetic Wrong Partner',
    countries_iso: ['TH'],
    merchant_domains: ['syntheticwrong.invalid'],
  }),
  offer(1, {
    source: 'involve',
    offer_id: 7101,
    offer_name: 'Synthetic Brand One - CPS',
    partner_display_name: 'Synthetic Brand One',
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  // Legacy rows have no `source`; Involve reads them too.
  offer(3, {
    offer_id: 7102,
    offer_name: 'Synthetic Brand Two',
    countries_iso: ['TH'],
    preview_url: 'https://synthetictwo.invalid/shop',
  }),
  // A pair for one Involve id: the legacy row has the higher id and is
  // inserted first, so only the sort by id puts the Involve row first.
  offer(5, {
    offer_id: 7103,
    offer_name: 'Synthetic Legacy Three',
    countries_iso: ['TH'],
  }),
  offer(4, {
    source: 'involve',
    offer_id: 7103,
    offer_name: 'Synthetic Brand Three',
    countries_iso: ['TH'],
  }),
  offer(6, {
    source: 'accesstrade',
    offer_id: 7104,
    offer_name: 'Synthetic Brand Four - CPA',
    partner_display_name: '   ',
    countries_iso: ['TH', 'SG'],
    merchant_domains: ['syntheticfour.invalid'],
  }),
  offer(7, {
    source: 'optimise',
    offer_id: 7105,
    offer_name: 'Synthetic Brand Five',
    countries: 'Thailand',
    merchant_domains: ['syntheticfive.invalid'],
  }),
  // Already in a brand: Find shows where. The brand is the deleted one, so
  // the row adds a programme to no live brand.
  offer(8, {
    source: 'involve',
    offer_id: 7106,
    offer_name: 'Synthetic Brand One - Added',
    brand_id: brandId(5),
    countries_iso: ['TH'],
  }),
  // A pair for one Involve id where only the Involve row is in a brand: the
  // answer is "already added" only when the read takes both rows. The legacy
  // row sorts first in the index.
  offer(18, {
    offer_id: 7115,
    offer_name: 'Synthetic Brand One - Pair',
    countries_iso: ['TH'],
  }),
  offer(19, {
    source: 'involve',
    offer_id: 7115,
    offer_name: 'Synthetic Brand One - Pair',
    brand_id: brandId(5),
    countries_iso: ['TH'],
  }),
  offer(9, {
    source: 'involve',
    offer_id: 7107,
    offer_name: 'Synthetic Brand Seven',
    countries_iso: ['TH'],
    merchant_domains: ['syntheticseven.invalid'],
  }),
  offer(10, {
    source: 'involve',
    offer_id: 7108,
    offer_name: 'Synthetic Brand One',
    is_global: true,
    merchant_domains: ['syntheticone.invalid'],
  }),
  offer(11, {
    source: 'involve',
    offer_id: 7109,
    offer_name: 'Synthetic Brand One - Vietnam',
    countries_iso: ['VN'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  offer(12, {
    source: 'involve',
    offer_id: 7110,
    offer_name: 'Synthetic Brand Ten',
  }),
  offer(13, {
    source: 'involve',
    offer_id: 7111,
    offer_name: 'Synthetic Brand Eleven',
    countries_iso: ['TH'],
    merchant_domains: ['syntheticeleven.invalid'],
  }),
  offer(14, {
    source: 'involve',
    offer_id: 7112,
    offer_name: 'Synthetic Capped',
    countries_iso: ['TH'],
    merchant_domains: ['syntheticcapped.invalid'],
  }),
  // Only a partner tracking host: it never counts as a website.
  offer(15, {
    source: 'involve',
    offer_id: 7113,
    offer_name: 'Synthetic Brand One - Tracking Only',
    countries_iso: ['TH'],
    preview_url: `https://${PARTNER_TRACKING_HOSTS.involve_asia[1]}/synthetic-0001`,
  }),
  offer(16, {
    source: 'involve',
    offer_id: 7114,
    offer_name: 'Synthetic Brand One - Preview Only',
    countries_iso: ['TH'],
    preview_url: 'https://www.SyntheticOne.invalid/shop?ref=synthetic',
  }),
  // Decoy: another campaign id of the same partner.
  offer(17, {
    source: 'involve',
    offer_id: 7199,
    offer_name: 'Synthetic Decoy Campaign',
    countries_iso: ['TH'],
  }),
];

/** Brands whose names the rule may match, and the programmes they hold. */
const BRANDS: Row[] = [
  brand(1, 'Synthetic Brand One', {
    logo: 'https://example.invalid/logo-one.png',
    default_country: 'TH',
  }),
  brand(2, 'Synthetic Brand One Mall', { default_country: 'TH' }),
  brand(3, 'Synthetic Brand One', { default_country: 'TH' }),
  brand(4, 'Synthetic Brand One TH', {
    disabled: true,
    switched_off: SWITCHED_OFF,
    default_country: 'TH',
  }),
  // Deleted: disabled with no switch-off record. The query leaves it out.
  brand(5, 'Synthetic Brand One', { disabled: true, default_country: 'TH' }),
  brand(6, 'Synthetic Brand One Global', { is_global: true }),
  // Read by the close-name read, refused by the rule.
  brand(7, 'Synthetic Brand Two', { default_country: 'TH' }),
  brand(8, 'Synthetic Brand One SG', { default_country: 'SG' }),
  brand(9, 'Synthetic Brand Onestop', { default_country: 'TH' }),
  brand(10, 'Synthetic Brand Four', { default_country: 'TH' }),
  brand(11, 'Synthetic Brand Five', { default_country: 'TH' }),
  // The read leaves out a name that does not start with the key's first word.
  brand(12, 'Other Synthetic Name', { default_country: 'TH' }),
  // Eleven: one brand per rule of the order. No programme, one, two, a tie
  // on the programme count, and a website that only works in another country.
  brand(21, 'Synthetic Brand Eleven', { default_country: 'TH' }),
  brand(22, 'Synthetic Brand Eleven', { default_country: 'TH' }),
  brand(23, 'Synthetic Brand Eleven', { default_country: 'TH' }),
  brand(24, 'Synthetic Brand Eleven', { default_country: 'TH' }),
  brand(25, 'Synthetic Brand Eleven', { is_global: true }),
  // Twelve brands whose names start with the campaign's: the list is capped.
  ...Array.from({ length: 12 }, (_, index) =>
    brand(
      40 + index,
      `Synthetic Capped ${String(index + 1).padStart(2, '0')}`,
      {
        default_country: 'TH',
      },
    ),
  ),
];

const PROGRAMMES: Row[] = [
  // Brand One: Thai programme with another site, Singapore one with the site.
  programme(101, 1, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['otherone.invalid'],
  }),
  programme(102, 1, 'accesstrade', {
    countries_iso: ['SG'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(103, 3, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(104, 2, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(105, 4, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(106, 5, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(107, 6, 'involve', {
    is_global: true,
    countries_iso: ['INTERNATIONAL'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(108, 7, 'involve', {
    countries_iso: ['TH'],
    preview_url: 'https://synthetictwo.invalid/',
  }),
  programme(109, 8, 'accesstrade', {
    countries_iso: ['SG'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(110, 9, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
  programme(111, 10, 'accesstrade', {
    countries_iso: ['TH', 'SG'],
    merchant_domains: ['syntheticfour.invalid'],
  }),
  // A legacy programme with no source reads as a manual one.
  programme(112, 11, undefined, {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticfive.invalid'],
  }),
  programme(121, 22, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticeleven.invalid'],
  }),
  programme(122, 23, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticeleven.invalid'],
  }),
  programme(123, 23, 'accesstrade', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticeleven.invalid'],
  }),
  programme(124, 24, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticeleven.invalid'],
  }),
  programme(125, 25, 'involve', {
    countries_iso: ['SG'],
    merchant_domains: ['syntheticeleven.invalid'],
  }),
  ...Array.from({ length: 12 }, (_, index) =>
    programme(140 + index, 40 + index, 'involve', {
      countries_iso: ['TH'],
      merchant_domains: ['syntheticcapped.invalid'],
    }),
  ),
  // Decoy: a programme of a brand no step reads as a candidate (its name does
  // not start with the key's first word), with the website of Brand One. Only
  // the `brand_id` clause of the programme read keeps it out of every answer.
  programme(160, 12, 'involve', {
    countries_iso: ['TH'],
    merchant_domains: ['syntheticone.invalid'],
  }),
];

/** Steps run as head office (the default caller), in this order. */
const HQ_STEPS: Array<[string, RecordedRequest]> = [
  [
    '10-involve-campaign-matches-brands-and-recommends-the-site-match',
    match('involve', '7101'),
  ],
  [
    '11-accesstrade-with-the-same-id-reads-the-accesstrade-row',
    match('accesstrade', '7101'),
  ],
  [
    '12-optimise-campaign-reads-countries-from-the-text',
    match('optimise', '7105'),
  ],
  ['13-involve-reads-a-legacy-row-with-no-source', match('involve', '7102')],
  ['14-involve-pair-takes-the-oldest-row-first', match('involve', '7103')],
  ['15-campaign-with-no-row-is-not-found', match('involve', '7999')],
  [
    '16-campaign-of-another-partner-is-not-found-for-involve',
    match('involve', '7104'),
  ],
  [
    '16b-legacy-row-with-no-source-is-not-found-for-another-partner',
    match('accesstrade', '7102'),
  ],
  ['17-campaign-already-in-a-brand-is-already-added', match('involve', '7106')],
  [
    '17b-pair-with-one-row-in-a-brand-is-already-added',
    match('involve', '7115'),
  ],
  [
    '18-campaign-with-no-similar-brand-lists-no-candidates',
    match('involve', '7107'),
  ],
  [
    '19-name-typed-replaces-the-campaign-name',
    match('involve', '7101', { name: '  Synthetic Brand Two  ' }),
  ],
  [
    '20-name-typed-with-partner-text-reads-as-the-bare-name',
    match('involve', '7101', { name: 'Synthetic Brand One TH - CPS' }),
  ],
  [
    '21-name-with-no-letters-reads-no-brands',
    match('involve', '7101', { name: '---' }),
  ],
  [
    '22-campaign-with-a-blank-display-name-uses-the-offer-name',
    match('accesstrade', '7104'),
  ],
  [
    '23-empty-websites-replace-the-campaign-websites',
    match('involve', '7101', { websites: [] }),
  ],
  [
    '24-typed-website-of-the-same-site-matches-by-website',
    match('involve', '7101', {
      websites: [
        'https://www.SyntheticOne.invalid/Shop',
        'syntheticone.invalid',
      ],
    }),
  ],
  [
    '25-typed-website-of-another-site-matches-by-name-only',
    match('involve', '7101', { websites: ['synthetictwo.invalid'] }),
  ],
  [
    '26-preview-url-gives-the-website-when-no-domains-are-reviewed',
    match('involve', '7114'),
  ],
  [
    '27-partner-tracking-host-never-counts-as-a-website',
    match('involve', '7113'),
  ],
  ['28-worldwide-campaign-brings-every-market-tab', match('involve', '7108')],
  ['29-campaign-with-no-country-lists-no-country', match('involve', '7110')],
  ['30-order-of-candidates-follows-the-rule', match('involve', '7111')],
  ['31-candidates-are-capped-at-ten-per-country', match('involve', '7112')],
];

/** Steps refused before the service runs, for each distinct input fault. */
const REFUSED_STEPS: Array<[string, RecordedRequest]> = [
  ['40-partner-outside-the-list-is-refused', match('impact', '7101')],
  ['41-campaign-id-with-letters-is-refused', match('involve', '71O1')],
  [
    '42-campaign-id-over-fifteen-digits-is-refused',
    match('involve', '1234567890123456'),
  ],
  [
    '43-campaign-id-as-a-number-is-refused',
    post({ partner: 'involve', campaign_id: 7101 }),
  ],
  ['44-unknown-key-is-refused', match('involve', '7101', { country: 'TH' })],
  ['45-blank-name-is-refused', match('involve', '7101', { name: '   ' })],
  [
    '46-name-over-120-characters-is-refused',
    match('involve', '7101', { name: 'S'.repeat(121) }),
  ],
  [
    '47-null-websites-are-refused',
    match('involve', '7101', { websites: null }),
  ],
  [
    '48-websites-that-are-not-a-list-are-refused',
    match('involve', '7101', { websites: 'syntheticone.invalid' }),
  ],
  [
    '49-more-than-twenty-websites-are-refused',
    match('involve', '7101', {
      websites: Array.from({ length: 21 }, (_, i) => `site${i}.invalid`),
    }),
  ],
  [
    '50-website-over-253-characters-is-refused',
    match('involve', '7101', { websites: [`${'a'.repeat(250)}.invalid`] }),
  ],
  [
    '51-website-that-is-not-text-is-refused',
    match('involve', '7101', { websites: [42] }),
  ],
  [
    '52-website-that-is-not-a-website-name-is-refused-by-the-service',
    match('involve', '7101', { websites: ['not a website'] }),
  ],
  [
    '53-partner-tracking-host-as-typed-website-is-refused-by-the-service',
    match('involve', '7101', {
      websites: [`${PARTNER_TRACKING_HOSTS.involve_asia[1]}`],
    }),
  ],
  [
    '54-website-that-is-an-ip-address-is-refused-by-the-service',
    match('involve', '7101', { websites: ['203.0.113.7'] }),
  ],
];

/**
 * Steps that read rows of their own: put in before the step and taken out
 * after it, so the seeds the other steps read stay as they are.
 */
const OWN_ROW_STEPS: Array<
  [string, RecordedRequest, { offers?: Row[]; brands?: Row[] }]
> = [
  [
    '70-name-longer-than-32-letters-is-read-by-its-first-ones',
    match('involve', '7120'),
    {
      offers: [
        offer(31, {
          source: 'involve',
          offer_id: 7120,
          offer_name: 'Synthetic Brand Longname Alphabetical Extension',
          countries_iso: ['TH'],
        }),
      ],
      brands: [
        brand(60, 'Synthetic Brand Longname Alphabetical Extension', {
          default_country: 'TH',
        }),
        brand(61, 'Synthetic Brand Longname Alphabetical Extension Mall', {
          default_country: 'TH',
        }),
      ],
    },
  ],
  [
    '71-name-of-one-word-reads-the-brands-that-start-with-it',
    match('involve', '7121'),
    {
      offers: [
        offer(32, {
          source: 'involve',
          offer_id: 7121,
          offer_name: 'Syntheticsolo',
          countries_iso: ['TH'],
        }),
      ],
      brands: [
        brand(62, 'Syntheticsolo', { default_country: 'TH' }),
        brand(63, 'Syntheticsolo Mall', { default_country: 'TH' }),
      ],
    },
  ],
  [
    '72-name-with-a-number-reads-the-number-as-it-is',
    match('involve', '7122'),
    {
      offers: [
        offer(33, {
          source: 'involve',
          offer_id: 7122,
          offer_name: 'Synthetic Brand 7',
          countries_iso: ['TH'],
        }),
      ],
      brands: [
        brand(64, 'Synthetic Brand 7 Mall', { default_country: 'TH' }),
        brand(65, 'Synthetic Brand 70', { default_country: 'TH' }),
      ],
    },
  ],
  [
    '73-brand-written-as-one-word-is-a-similar-name',
    match('involve', '7101'),
    { brands: [brand(66, 'SyntheticBrandOne', { default_country: 'TH' })] },
  ],
  [
    '74-partners-of-a-brand-follow-the-list-then-other-names-from-a-to-z',
    match('involve', '7101'),
    {
      offers: [
        programme(131, 1, 'zeta_net', {
          countries_iso: ['TH'],
          merchant_domains: ['syntheticone.invalid'],
        }),
        programme(132, 1, 'alpha_net', {
          countries_iso: ['TH'],
          merchant_domains: ['syntheticone.invalid'],
        }),
      ],
    },
  ],
];

/** Steps where the caller is another admin: the change is undone after. */
const CALLER_STEPS: Array<[string, RecordedRequest, Row]> = [
  [
    '60-viewer-is-refused-on-a-support-route',
    match('involve', '7101'),
    { role: 'viewer' },
  ],
  [
    '60b-support-role-is-let-in-on-a-support-route',
    match('involve', '7102'),
    { role: 'support' },
  ],
  [
    '61-custom-role-without-the-permission-is-refused',
    match('involve', '7101'),
    { role: 'custom-role-recorded', permissions: ['other:manage'] },
  ],
  [
    '62-custom-role-with-the-permission-is-let-in',
    match('involve', '7102'),
    { role: 'custom-role-recorded', permissions: ['brands:manage'] },
  ],
  [
    '63-country-team-sees-its-market-and-the-brands-of-its-market-only',
    match('involve', '7101'),
    { scope: { kind: 'country', countryCodes: ['TH'] } },
  ],
  [
    '64-country-team-cannot-join-a-worldwide-brand-and-sees-other-markets-closed',
    match('involve', '7108'),
    { scope: { kind: 'country', countryCodes: ['TH'] } },
  ],
  [
    '65-country-team-with-no-market-of-the-campaign-reads-no-brand',
    match('involve', '7109'),
    { scope: { kind: 'country', countryCodes: ['TH'] } },
  ],
  [
    '66-country-team-of-another-market-sees-that-market-and-closes-the-rest',
    match('accesstrade', '7104'),
    { scope: { kind: 'country', countryCodes: ['SG'] } },
  ],
  [
    '67-country-assignment-with-no-country-reads-no-brand',
    match('involve', '7101'),
    { scope: { kind: 'country', countryCodes: [] } },
  ],
  [
    '68-region-team-may-join-a-worldwide-brand',
    match('involve', '7108'),
    { scope: { kind: 'region', regionIds: ['sea'] } },
  ],
  [
    '69-region-team-with-an-unknown-region-reads-no-brand',
    match('involve', '7101'),
    { scope: { kind: 'region', regionIds: ['nowhere'] } },
  ],
];

/**
 * The listed calls (1 is the first) of a model's `find` fail, and the others
 * run as usual. Both brand reads start together, so a failure of one alone
 * would leave the other in flight when the answer is sent: both fail.
 */
const STORE_FAILURES: Array<
  [
    string,
    'findCampaignRows' | 'findBrandsByName' | 'findProgrammesOfBrands',
    string,
  ]
> = [
  ['80-campaign-read-fails-and-answers-500', 'findCampaignRows', '7101'],
  ['81-both-brand-reads-fail-and-answer-500', 'findBrandsByName', '7101'],
  ['82-programme-read-fails-and-answers-500', 'findProgrammesOfBrands', '7101'],
];

async function insertBrandRow(ctx: AdminF7PgContext, r: Row): Promise<void> {
  await ctx.pool.query(
    `INSERT INTO "${ctx.schema}".brands (
      id, brand_name, brand_slug, default_country, is_global,
      logo, description, switched_off, disabled, created_at, updated_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)`,
    [
      hexOf(r._id as Types.ObjectId | string),
      (r.brand_name as string | undefined) ?? null,
      (r.brand_slug as string | undefined) ?? null,
      (r.default_country as string | undefined) ?? null,
      (r.is_global as boolean | undefined) ?? null,
      (r.logo as string | undefined) ?? null,
      (r.description as string | undefined) ?? '',
      r.switched_off ? JSON.stringify(r.switched_off) : null,
      Boolean(r.disabled ?? false),
      (r.createdAt as Date | undefined) ?? SEEDED_AT,
      (r.updatedAt as Date | undefined) ?? SEEDED_AT,
    ],
  );
}

describePg('admin brand match, recorded responses (postgres, #6424)', () => {
  jest.setTimeout(120_000);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let adapter: PostgresBrandMatchAdapter;
  let seq = 0;
  const replayed = new Set<string>();
  const dir = path.join(
    __dirname,
    '../../test-support/recorded/admin-brand-match',
  );
  const replay = (name: string, req: RecordedRequest) =>
    replayAdminF7Http(app, dir, name, req, replayed, {
      ignoreEtag: true,
      ignoreVersionKey: true,
    });

  beforeAll(async () => {
    jest.useFakeTimers({
      now: new Date('2026-11-15T05:00:00.000Z'),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    });
    ctx = await startAdminF7Pg('admin_brand_match');
    adapter = new PostgresBrandMatchAdapter(ctx.pool, { schema: ctx.schema });
    const moduleRef = await Test.createTestingModule({
      controllers: [BrandMatchController],
      providers: [
        BrandMatchService,
        { provide: BrandMatchPort, useValue: adapter },
        AdminActivityService,
        {
          provide: AdminActivityPort,
          useValue: new PostgresAdminActivityAdapter(ctx.pool, ctx.schema),
        },
        AdminScopeService,
        {
          provide: AdminScopePort,
          useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
        },
        AdminRoleService,
        {
          provide: AdminRolesPort,
          useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
        },
        CountriesService,
        {
          provide: CountriesPort,
          useValue: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: AdminAccountsPort,
          useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
        },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => {
            getRequest: () => { user?: unknown };
          };
        }) => {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .overrideGuard(AdminForwarderGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(WebMcpBudgetGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();

    for (const row of [...CAMPAIGNS, ...PROGRAMMES]) {
      seq += 1;
      await insertAdminF7OfferRow(ctx, row, seq);
    }
    for (const row of BRANDS) {
      await insertBrandRow(ctx, row);
    }
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkEveryStepReplayed(replayed, dir);
    } finally {
      await app?.close();
      await ctx?.close();
    }
  });

  it.each(HQ_STEPS)('%s', (name, req) => replay(name, req));

  it.each(REFUSED_STEPS)('%s', (name, req) => replay(name, req));

  it.each(OWN_ROW_STEPS)('%s', async (name, req, own) => {
    const offerRows = own.offers ?? [];
    const brandRows = own.brands ?? [];
    for (const row of offerRows) {
      seq += 1;
      await insertAdminF7OfferRow(ctx, row, seq);
    }
    for (const row of brandRows) {
      await insertBrandRow(ctx, row);
    }
    try {
      await replay(name, req);
    } finally {
      if (offerRows.length) {
        await ctx.pool.query(
          `DELETE FROM "${ctx.schema}".offers WHERE id = ANY($1::text[])`,
          [offerRows.map((r) => hexOf(r._id as Types.ObjectId | string))],
        );
      }
      if (brandRows.length) {
        await ctx.pool.query(
          `DELETE FROM "${ctx.schema}".brands WHERE id = ANY($1::text[])`,
          [brandRows.map((r) => hexOf(r._id as Types.ObjectId | string))],
        );
      }
    }
  });

  it.each(CALLER_STEPS)('%s', async (name, req, change) => {
    const saved = { ...caller };
    Object.assign(caller, change);
    try {
      await replay(name, req);
    } finally {
      for (const key of Object.keys(caller)) delete caller[key];
      Object.assign(caller, saved);
    }
  });

  it.each(STORE_FAILURES)('%s', async (name, method, campaign) => {
    const spy = jest
      .spyOn(adapter, method)
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay(name, match('involve', campaign));
    } finally {
      spy.mockRestore();
    }
  });
});
