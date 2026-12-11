import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Types } from 'mongoose';
import {
  ADMIN_V2_SEARCH_RULE_KEYWORD_MAX_LENGTH,
  ADMIN_V2_SEARCH_RULE_KEYWORDS_MAX,
} from '@gogocash/contracts';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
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
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import {
  encodeSearchRuleRow,
  PostgresSearchRulesAdapter,
} from './search-rules.postgres.adapter';
import { SearchRulesPort } from './search-rules.port';
import { PostgresSearchTermsAdapter } from './search-terms.postgres.adapter';
import { SearchTermsPort } from './search-terms.port';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import {
  RECORDING_ADMIN,
  SEEDED_AT,
  STEP_BASE,
  asCaller,
  assertUniqueNumbers,
  defined,
  failing,
  fixedId,
  numberedSteps,
  pinObjectIds,
  seededHoursLater,
  setStepClock,
  without,
  type Around,
  type Row,
  type StepOf,
} from './testing/search-recording-kit';

/**
 * #6424 Wave F Track F7: Pure-PG mirror of `search-rules.recorded.mongo.spec.ts`.
 * Replays every recorded HTTP interaction against real PostgreSQL 19.
 */
const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const BASE = '/admin/search';
const offerId = (n: number) => fixedId(1, n);
const ruleId = (n: number) => fixedId(2, n);
/** An offer id no row carries. */
const NO_OFFER = fixedId(1, 999);
/** A rule id no row carries. */
const NO_RULE = fixedId(2, 999);

const get = (path: string): RecordedRequest => ({
  method: 'GET',
  path: `${BASE}/${path}`,
});
const send = (
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): RecordedRequest => ({
  method,
  path: `${BASE}/${path}`,
  ...(body === undefined ? {} : { body }),
});

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const VIETNAM = { scope: { kind: 'country', countryCodes: ['VN'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_SUBJECT = { sub: undefined };
const SUPPORT = { role: 'support' };
const VIEWER = { role: 'viewer' };
const CUSTOM_WITH = {
  role: 'custom-role-recorded',
  permissions: ['brands:manage'],
};
const CUSTOM_WITHOUT = {
  role: 'custom-role-recorded',
  permissions: ['other:manage'],
};

/** One shop. Its market is what a country team's scope is read against. */
function offer(n: number, row: Row): Row {
  return {
    _id: offerId(n),
    source: 'involve',
    offer_id: 24000 + n,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** One stored rule. `offer_id` is the hex text of the shop's `_id`. */
function rule(n: number, shop: Types.ObjectId | string, row: Row = {}): Row {
  return {
    _id: ruleId(n),
    offer_id: String(shop),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const offers = (): Row[] => [
  offer(1, {
    offer_name: 'Synthetic Hotel Shop',
    offer_name_display: 'Synthetic Hotel Display',
    countries_iso: ['TH'],
  }),
  // A display name of blanks: the shop's own name is used.
  offer(2, {
    offer_name: 'Synthetic Travel Shop',
    offer_name_display: '   ',
    countries_iso: ['VN'],
  }),
  offer(3, {
    offer_name: 'Synthetic Fashion Shop',
    countries_iso: ['TH', 'VN'],
  }),
  offer(4, {
    offer_name: 'Synthetic Global Shop',
    countries_iso: ['INTERNATIONAL'],
  }),
  // A legacy shop: its markets are only in the text.
  offer(5, { offer_name: 'Synthetic Legacy Shop', countries: 'Thailand' }),
  // No market at all.
  offer(6, { offer_name: 'Synthetic No Market Shop' }),
  // No name at all.
  offer(7, { countries_iso: ['TH'] }),
  // Read by no rule: no step lists it.
  offer(8, { offer_name: 'Synthetic Unused Shop', countries_iso: ['TH'] }),
];

/**
 * The stored rules, inserted in an order that is neither the order of their
 * updates nor of their creation, so the sort of the list shows. Rules 1 and 2
 * share an update time and differ in creation time; rule 3 has the oldest
 * creation and a late update (only rules 9 and 10 were updated after it).
 */
const rules = (): Row[] => [
  rule(1, offerId(1), {
    treatment: 'pinned',
    keywords: [' Hotel ', 'HOTEL', 'travel'],
    weight: 5,
    boost_weight: 1,
    is_active: true,
    createdAt: seededHoursLater(1),
    updatedAt: seededHoursLater(3),
  }),
  rule(2, offerId(2), {
    treatment: 'boost',
    keywords: ['hotel'],
    weight: 3,
    boost_weight: 1,
    is_active: true,
    createdAt: seededHoursLater(2),
    updatedAt: seededHoursLater(3),
  }),
  // A legacy rule: no treatment, no weight, no keywords, no flag.
  rule(3, offerId(3), {
    boost_weight: 2.5,
    createdAt: seededHoursLater(0),
    updatedAt: seededHoursLater(6),
  }),
  // Neither a weight nor a legacy weight.
  rule(4, offerId(4), {
    treatment: 'boost',
    keywords: ['sale'],
    createdAt: seededHoursLater(4),
    updatedAt: seededHoursLater(4),
  }),
  rule(5, offerId(1), {
    treatment: 'blocked',
    keywords: ['casino'],
    weight: 9,
    boost_weight: 1,
    is_active: false,
    createdAt: seededHoursLater(5),
    updatedAt: seededHoursLater(2),
  }),
  // The offer id is not an id at all; a weight of 0 is a weight.
  rule(6, 'not-an-object-id', {
    treatment: 'boost',
    keywords: ['misc'],
    weight: 0,
    boost_weight: 1,
    createdAt: seededHoursLater(6),
    updatedAt: seededHoursLater(1),
  }),
  // The shop is gone.
  rule(7, NO_OFFER, {
    treatment: 'pinned',
    keywords: ['ghost'],
    weight: 2,
    createdAt: seededHoursLater(7),
    updatedAt: seededHoursLater(0),
  }),
  rule(8, offerId(5), {
    treatment: 'boost',
    keywords: ['legacy'],
    weight: 1,
    boost_weight: 1,
    createdAt: seededHoursLater(8),
    updatedAt: seededHoursLater(5),
  }),
  rule(9, offerId(6), {
    treatment: 'boost',
    keywords: ['nomarket'],
    weight: 1,
    boost_weight: 1,
    createdAt: seededHoursLater(9),
    updatedAt: seededHoursLater(7),
  }),
  // The shop has no name at all.
  rule(10, offerId(7), {
    treatment: 'boost',
    keywords: ['unnamed'],
    weight: 1,
    boost_weight: 1,
    createdAt: seededHoursLater(10),
    updatedAt: seededHoursLater(8),
  }),
];

type World = { offers?: Row[]; rules?: Row[] };
type Opts = {
  world?: World;
  as?: Row;
  around?: Around;
};
type Step = StepOf<Opts>;

const numbered = (start: number, list: Array<StepOf<Opts>>): Step[] =>
  numberedSteps(start, list);

/** The seeded rules with these numbers, in their stored order. */
const only = (...numbers: number[]): Row[] =>
  rules().filter((row) =>
    numbers.some((n) => String(ruleId(n)) === String(row._id)),
  );

const h = seededHoursLater;

/**
 * Rules that share keywords, for the clash checks. `hotel`: two pinned rules
 * of one weight (the older wins), a pinned one below them, a boost above every
 * weight, and an inactive pinned rule above them all. `travel`: a legacy rule
 * with only a boost weight, a boost with a weight beside a smaller boost
 * weight, and a pinned one with no weight at all. `sauna`: three creation
 * times (a date, none and text).
 */
const clashRules = (): Row[] => [
  rule(21, offerId(1), {
    treatment: 'pinned',
    keywords: ['hotel', 'spa'],
    weight: 5,
    boost_weight: 1,
    is_active: true,
    createdAt: h(1),
    updatedAt: h(1),
  }),
  rule(22, offerId(2), {
    treatment: 'pinned',
    keywords: ['Hotel'],
    weight: 9,
    boost_weight: 1,
    createdAt: h(3),
    updatedAt: h(3),
  }),
  rule(23, offerId(3), {
    treatment: 'pinned',
    keywords: ['hotel'],
    weight: 9,
    boost_weight: 1,
    createdAt: h(2),
    updatedAt: h(2),
  }),
  rule(24, offerId(4), {
    treatment: 'boost',
    keywords: ['hotel'],
    weight: 20,
    boost_weight: 20,
    createdAt: h(4),
    updatedAt: h(4),
  }),
  rule(25, offerId(5), {
    treatment: 'blocked',
    keywords: ['casino'],
    createdAt: h(5),
    updatedAt: h(5),
  }),
  // Inactive: the read leaves it out, though it would win the keyword.
  rule(26, offerId(1), {
    treatment: 'pinned',
    keywords: ['hotel'],
    weight: 50,
    boost_weight: 1,
    is_active: false,
    createdAt: h(6),
    updatedAt: h(6),
  }),
  rule(27, offerId(2), {
    keywords: ['travel'],
    boost_weight: 3,
    createdAt: h(7),
    updatedAt: h(7),
  }),
  rule(28, offerId(3), {
    treatment: 'boost',
    keywords: ['travel'],
    weight: 2,
    boost_weight: 1,
    createdAt: h(8),
    updatedAt: h(8),
  }),
  rule(33, offerId(4), {
    treatment: 'pinned',
    keywords: ['travel'],
    createdAt: h(9),
    updatedAt: h(9),
  }),
  without(
    rule(29, offerId(4), {
      treatment: 'pinned',
      keywords: ['sauna'],
      weight: 1,
      boost_weight: 1,
      updatedAt: h(10),
    }),
    'createdAt',
  ),
  rule(30, offerId(3), {
    treatment: 'pinned',
    keywords: ['sauna'],
    weight: 1,
    boost_weight: 1,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: h(11),
  }),
  rule(32, offerId(1), {
    treatment: 'pinned',
    keywords: ['sauna'],
    weight: 1,
    boost_weight: 1,
    createdAt: h(12),
    updatedAt: h(12),
  }),
  // The shop is gone.
  rule(31, NO_OFFER, {
    treatment: 'pinned',
    keywords: ['ghost'],
    weight: 2,
    boost_weight: 1,
    createdAt: h(13),
    updatedAt: h(13),
  }),
  // Stored with the very creation text a draft is given, so that a draft with
  // this rule's treatment and weight ties with it in every respect.
  rule(35, offerId(3), {
    treatment: 'pinned',
    keywords: ['tie'],
    weight: 3,
    boost_weight: 1,
    createdAt: '9999-12-31T00:00:00.000Z',
    updatedAt: h(15),
  }),
  // The only rule on `low`, lighter than a draft that has no weight.
  rule(34, offerId(2), {
    treatment: 'boost',
    keywords: ['low'],
    weight: 0.5,
    boost_weight: 0.5,
    createdAt: h(14),
    updatedAt: h(14),
  }),
];

/**
 * The boost rules the list reads: boost rules and legacy rules with no
 * treatment, heaviest first. Pinned and blocked rules carry the highest
 * weights and are left out. One rule has no weight at all, one is inactive.
 */
const boostRuleRows = (): Row[] => [
  rule(51, offerId(1), {
    treatment: 'boost',
    weight: 1,
    boost_weight: 1,
    is_active: true,
  }),
  rule(52, offerId(2), {
    treatment: 'boost',
    weight: 7,
    boost_weight: 7,
    is_active: true,
  }),
  rule(53, offerId(3), { boost_weight: 4, reason: 'Synthetic legacy rule' }),
  without(
    rule(54, offerId(4), { treatment: 'boost', is_active: true }),
    'boost_weight',
  ),
  rule(55, offerId(1), {
    treatment: 'pinned',
    weight: 99,
    boost_weight: 99,
    is_active: true,
  }),
  rule(56, offerId(1), {
    treatment: 'blocked',
    boost_weight: 98,
    is_active: true,
  }),
  rule(57, offerId(3), {
    treatment: 'boost',
    weight: 2.5,
    boost_weight: 2.5,
    is_active: true,
  }),
  rule(58, offerId(1), {
    treatment: 'boost',
    weight: 3,
    boost_weight: 3,
    is_active: false,
  }),
  rule(59, 'not-an-object-id', {
    treatment: 'boost',
    weight: 6,
    boost_weight: 6,
  }),
  rule(60, offerId(5), { treatment: 'boost', weight: 5, boost_weight: 5 }),
  rule(61, offerId(6), { treatment: 'boost', weight: 0.5, boost_weight: 0.5 }),
];

/** One weaker rule on `low`, for the rule an update answers with. */
const peerLow = (): Row =>
  rule(40, offerId(1), {
    treatment: 'boost',
    keywords: ['low'],
    weight: 0.5,
    boost_weight: 0.5,
    createdAt: h(1),
    updatedAt: h(1),
  });

/** Every route behind the support gate: the dry-run check and the six that write. */
const GATED: Array<[string, () => RecordedRequest]> = [
  [
    'clash-check',
    () =>
      send('POST', 'rules/clash-check', {
        offer_id: String(offerId(1)),
        treatment: 'pinned',
        keywords: ['hotel'],
        weight: 4,
      }),
  ],
  [
    'create-rule',
    () =>
      send('POST', 'rules', {
        offer_id: String(offerId(1)),
        treatment: 'pinned',
        keywords: ['gate'],
        weight: 4,
      }),
  ],
  [
    'update-rule',
    () => send('PUT', `rules/${ruleId(1)}`, { is_active: false }),
  ],
  ['delete-rule', () => send('DELETE', `rules/${ruleId(1)}`)],
  [
    'create-boost-rule',
    () =>
      send('POST', 'boost-rules', {
        offer_id: String(offerId(1)),
        boost_weight: 4,
      }),
  ],
  [
    'update-boost-rule',
    () => send('PUT', `boost-rules/${ruleId(2)}`, { boost_weight: 6 }),
  ],
  ['delete-boost-rule', () => send('DELETE', `boost-rules/${ruleId(2)}`)],
];

/** Steps 10 to 30: three for each of the seven routes behind the support gate. */
const gateSteps = (): Step[] =>
  GATED.flatMap(([route, request], index): Step[] => {
    const first = 10 + index * 3;
    return [
      [`${first}-viewer-is-refused-on-${route}`, request(), { as: VIEWER }],
      [
        `${first + 1}-support-role-is-let-in-on-${route}`,
        request(),
        { as: SUPPORT },
      ],
      [
        `${first + 2}-custom-role-with-the-permission-is-let-in-on-${route}`,
        request(),
        { as: CUSTOM_WITH },
      ],
    ];
  });

/** One more refusal of the role gate: a custom role without the permission. */
const customWithoutStep = (): Step[] =>
  numbered(31, [
    [
      'custom-role-without-the-permission-is-refused-on-clash-check',
      GATED[0][1](),
      { as: CUSTOM_WITHOUT },
    ],
  ]);

// ---------------------------------------------------------------------------
// GET /admin/search/rules
// ---------------------------------------------------------------------------
const listRuleSteps = (): Step[] =>
  numbered(35, [
    ['head-office-reads-every-rule-newest-update-first', get('rules')],
    [
      'viewer-reads-the-rules',
      get('rules'),
      { as: VIEWER, world: { rules: only(1, 2) } },
    ],
    [
      'no-rules-is-an-empty-list-and-reads-no-shop',
      get('rules'),
      { world: { rules: [] } },
    ],
    [
      'rules-with-no-valid-shop-id-read-no-shop',
      get('rules'),
      { world: { rules: only(6) } },
    ],
    [
      'country-team-th-reads-the-rules-of-shops-in-its-market-and-worldwide-shops',
      get('rules'),
      { as: THAILAND },
    ],
    [
      'country-team-vn-reads-the-rules-of-shops-in-its-market-and-worldwide-shops',
      get('rules'),
      { as: VIETNAM },
    ],
    [
      'country-with-no-market-reads-no-rule-and-still-reads-the-shops',
      get('rules'),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-reads-the-rules-of-shops-in-its-region-and-worldwide-shops',
      get('rules'),
      { as: REGION },
    ],
  ]);

// ---------------------------------------------------------------------------
// POST /admin/search/rules/clash-check
// ---------------------------------------------------------------------------
const clash = (more: Row = {}): RecordedRequest =>
  send(
    'POST',
    'rules/clash-check',
    defined({
      offer_id: String(offerId(1)),
      treatment: 'boost',
      keywords: ['hotel'],
      ...more,
    }),
  );
const clashWorld: Opts = { world: { rules: clashRules() } };

const clashSteps = (): Step[] =>
  numbered(50, [
    [
      'draft-boost-loses-the-keyword-to-the-older-of-two-equal-pinned-rules',
      clash({ weight: 1 }),
      clashWorld,
    ],
    [
      'draft-pinned-above-every-weight-wins-the-keyword',
      clash({ treatment: 'pinned', weight: 10 }),
      clashWorld,
    ],
    [
      'draft-pinned-with-the-top-weight-loses-the-age-tie',
      clash({ treatment: 'pinned', weight: 9 }),
      clashWorld,
    ],
    [
      'draft-blocked-wins-over-pinned-rules',
      clash({ treatment: 'blocked' }),
      clashWorld,
    ],
    [
      'draft-blocked-loses-the-age-tie-to-a-blocked-rule',
      clash({ treatment: 'blocked', keywords: ['casino'] }),
      clashWorld,
    ],
    [
      'draft-boost-with-no-weight-counts-one-and-beats-a-lighter-boost',
      clash({ keywords: ['low'] }),
      clashWorld,
    ],
    [
      'peers-weigh-their-weight-then-their-boost-weight-then-one',
      clash({ keywords: ['travel'] }),
      clashWorld,
    ],
    [
      'keywords-are-trimmed-lower-cased-and-listed-once-in-draft-order',
      clash({ keywords: [' SPA ', 'hotel', 'Hotel', '', 'Spa'], weight: 2 }),
      clashWorld,
    ],
    [
      'no-keywords-is-no-clash-and-reads-nothing',
      clash({ keywords: [] }),
      clashWorld,
    ],
    [
      'blank-keywords-are-no-clash-and-read-nothing',
      clash({ keywords: ['  ', ''] }),
      clashWorld,
    ],
    [
      'rule-id-leaves-the-rule-being-edited-out-of-its-peers',
      clash({
        treatment: 'pinned',
        weight: 9,
        rule_id: String(ruleId(22)),
      }),
      clashWorld,
    ],
    [
      'peers-show-a-stored-date-text-or-no-creation-time',
      clash({ keywords: ['sauna'], treatment: 'pinned', weight: 1 }),
      clashWorld,
    ],
    [
      'peer-of-a-shop-that-is-gone-and-a-draft-for-it-have-an-empty-name',
      clash({
        offer_id: String(NO_OFFER),
        keywords: ['ghost'],
        treatment: 'pinned',
        weight: 10,
      }),
      clashWorld,
    ],
    [
      'keyword-no-rule-holds-is-no-clash-but-reads-the-rules-and-shops',
      clash({ keywords: ['unheard'] }),
      clashWorld,
    ],
    [
      'keyword-at-the-length-limit-is-read',
      clash({
        keywords: ['k'.repeat(ADMIN_V2_SEARCH_RULE_KEYWORD_MAX_LENGTH)],
      }),
      clashWorld,
    ],
    [
      'keyword-over-the-length-limit-is-refused',
      clash({
        keywords: ['k'.repeat(ADMIN_V2_SEARCH_RULE_KEYWORD_MAX_LENGTH + 1)],
      }),
    ],
    [
      'keywords-at-the-count-limit-are-read',
      clash({
        keywords: Array.from(
          { length: ADMIN_V2_SEARCH_RULE_KEYWORDS_MAX },
          (_, i) => `kw${i}`,
        ),
      }),
      clashWorld,
    ],
    [
      'keywords-over-the-count-limit-are-refused',
      clash({
        keywords: Array.from(
          { length: ADMIN_V2_SEARCH_RULE_KEYWORDS_MAX + 1 },
          (_, i) => `kw${i}`,
        ),
      }),
    ],
    ['weight-of-zero-is-read', clash({ weight: 0 }), clashWorld],
    ['weight-of-1000-is-read', clash({ weight: 1000 }), clashWorld],
    ['weight-over-1000-is-refused', clash({ weight: 1001 })],
    ['weight-below-zero-is-refused', clash({ weight: -1 })],
    ['weight-that-is-text-is-refused', clash({ weight: '5' })],
    ['missing-shop-id-is-refused', clash({ offer_id: undefined })],
    ['shop-id-that-is-not-an-id-is-refused', clash({ offer_id: 'not-an-id' })],
    ['treatment-outside-the-list-is-refused', clash({ treatment: 'hidden' })],
    ['missing-treatment-is-refused', clash({ treatment: undefined })],
    ['missing-keywords-are-refused', clash({ keywords: undefined })],
    ['keywords-that-are-not-a-list-are-refused', clash({ keywords: 'hotel' })],
    ['keyword-that-is-not-text-is-refused', clash({ keywords: [5] })],
    ['rule-id-that-is-not-an-id-is-refused', clash({ rule_id: 'not-an-id' })],
    ['extra-key-is-refused', clash({ is_active: true })],
    [
      'country-team-reads-clashes-with-the-peers-of-every-market',
      clash({ treatment: 'pinned', weight: 1 }),
      { as: THAILAND, world: { rules: clashRules() } },
    ],
    [
      'country-team-is-refused-a-shop-of-another-market',
      clash({ offer_id: String(offerId(2)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-shop-that-is-gone',
      clash({ offer_id: String(NO_OFFER) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-worldwide-shop',
      clash({ offer_id: String(offerId(4)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-shop-with-no-market',
      clash({ offer_id: String(offerId(6)) }),
      { as: THAILAND },
    ],
    [
      'country-team-may-check-a-shop-whose-market-is-in-the-text-only',
      clash({ offer_id: String(offerId(5)) }),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-shop',
      clash(),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-may-check-a-worldwide-shop',
      clash({ offer_id: String(offerId(4)) }),
      { as: REGION },
    ],
    [
      'draft-equal-to-a-peer-in-treatment-weight-and-creation-text-does-not-win',
      clash({ treatment: 'pinned', weight: 3, keywords: ['tie'] }),
      clashWorld,
    ],
  ]);

// ---------------------------------------------------------------------------
// POST /admin/search/rules
// ---------------------------------------------------------------------------
const newRule = (more: Row = {}): RecordedRequest =>
  send(
    'POST',
    'rules',
    defined({
      offer_id: String(offerId(1)),
      treatment: 'pinned',
      keywords: ['fresh'],
      weight: 4,
      ...more,
    }),
  );

const createRuleSteps = (): Step[] =>
  numbered(100, [
    [
      'boost-with-a-weight-stores-it-as-weight-and-boost-weight',
      newRule({ treatment: 'boost', weight: 7 }),
    ],
    [
      'boost-with-no-weight-stores-a-boost-weight-of-one-and-no-weight',
      newRule({ treatment: 'boost', weight: undefined }),
    ],
    [
      'pinned-with-a-weight-stores-the-weight-and-the-default-boost-weight',
      newRule(),
    ],
    ['pinned-with-no-weight-stores-no-weight', newRule({ weight: undefined })],
    [
      'blocked-keeps-the-weight-it-is-given',
      newRule({ treatment: 'blocked', weight: 3 }),
    ],
    ['inactive-rule-is-stored-inactive', newRule({ is_active: false })],
    [
      'keywords-are-stored-trimmed-lower-cased-and-once',
      newRule({ keywords: [' Fresh ', 'FRESH', '', 'two words'] }),
    ],
    ['no-keywords-are-stored-as-an-empty-list', newRule({ keywords: [] })],
    [
      'boost-with-a-weight-of-zero-keeps-zero-as-its-boost-weight',
      newRule({ treatment: 'boost', weight: 0 }),
    ],
    ['weight-of-1000-is-stored', newRule({ weight: 1000 })],
    ['weight-over-1000-is-refused', newRule({ weight: 1001 })],
    ['weight-below-zero-is-refused', newRule({ weight: -1 })],
    ['weight-that-is-text-is-refused', newRule({ weight: '5' })],
    [
      'keyword-of-80-characters-is-stored',
      newRule({ keywords: ['k'.repeat(80)] }),
    ],
    [
      'keyword-of-81-characters-is-refused',
      newRule({ keywords: ['k'.repeat(81)] }),
    ],
    ['missing-shop-id-is-refused', newRule({ offer_id: undefined })],
    [
      'shop-id-that-is-not-an-id-is-refused',
      newRule({ offer_id: 'not-an-id' }),
    ],
    ['treatment-outside-the-list-is-refused', newRule({ treatment: 'hidden' })],
    ['missing-treatment-is-refused', newRule({ treatment: undefined })],
    ['missing-keywords-are-refused', newRule({ keywords: undefined })],
    [
      'keywords-that-are-not-a-list-are-refused',
      newRule({ keywords: 'fresh' }),
    ],
    ['keyword-that-is-not-text-is-refused', newRule({ keywords: [5] })],
    ['extra-key-is-refused', newRule({ reason: 'Synthetic reason' })],
    ['flag-that-is-text-is-refused', newRule({ is_active: 'yes' })],
    [
      'head-office-may-point-a-rule-at-a-shop-that-is-gone',
      newRule({ offer_id: String(NO_OFFER) }),
    ],
    [
      'saved-rule-answers-with-the-clashes-it-has',
      newRule({ treatment: 'boost', weight: 1, keywords: ['hotel'] }),
      clashWorld,
    ],
    [
      'caller-with-no-subject-saves-the-rule-and-writes-no-audit-row',
      newRule(),
      { as: NO_SUBJECT },
    ],
    [
      'country-team-saves-a-rule-for-a-shop-of-its-market',
      newRule(),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-shop-of-another-market',
      newRule({ offer_id: String(offerId(2)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-shop-that-is-gone',
      newRule({ offer_id: String(NO_OFFER) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-worldwide-shop',
      newRule({ offer_id: String(offerId(4)) }),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-shop',
      newRule(),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-saves-a-rule-for-a-worldwide-shop',
      newRule({ offer_id: String(offerId(4)) }),
      { as: REGION },
    ],
  ]);

// ---------------------------------------------------------------------------
// PUT /admin/search/rules/:id
// ---------------------------------------------------------------------------
const putRule = (id: Types.ObjectId | string, body: Row): RecordedRequest =>
  send('PUT', `rules/${id}`, body);

const updateRuleSteps = (): Step[] =>
  numbered(150, [
    [
      'shop-alone-moves-the-rule-to-another-shop',
      putRule(ruleId(2), { offer_id: String(offerId(3)) }),
    ],
    [
      'treatment-alone-changes-the-treatment',
      putRule(ruleId(2), { treatment: 'blocked' }),
    ],
    [
      'keywords-alone-are-stored-trimmed-lower-cased-and-once',
      putRule(ruleId(2), { keywords: [' Spa ', 'HOTEL', 'hotel'] }),
    ],
    [
      'weight-alone-sets-the-weight-and-the-boost-weight',
      putRule(ruleId(2), { weight: 6 }),
    ],
    [
      'flag-alone-switches-the-rule-off',
      putRule(ruleId(2), { is_active: false }),
    ],
    [
      'all-five-fields-change-together',
      putRule(ruleId(2), {
        offer_id: String(offerId(3)),
        treatment: 'pinned',
        keywords: ['Fresh'],
        weight: 8,
        is_active: false,
      }),
    ],
    [
      'update-with-no-fields-changes-only-the-update-time-and-writes-no-audit-row',
      putRule(ruleId(2), {}),
    ],
    [
      'same-weight-and-flag-write-no-audit-row-but-still-set-the-boost-weight',
      putRule(ruleId(2), { weight: 3, is_active: true }),
    ],
    ['weight-of-zero-is-stored', putRule(ruleId(2), { weight: 0 })],
    [
      'unknown-rule-answers-an-empty-body-for-head-office',
      putRule(NO_RULE, { is_active: false }),
    ],
    [
      'rule-id-that-is-not-an-id-is-refused',
      putRule('not-an-id', { is_active: false }),
    ],
    [
      'treatment-outside-the-list-is-refused',
      putRule(ruleId(2), { treatment: 'hidden' }),
    ],
    ['weight-over-1000-is-refused', putRule(ruleId(2), { weight: 1001 })],
    ['weight-below-zero-is-refused', putRule(ruleId(2), { weight: -1 })],
    [
      'keywords-that-are-not-a-list-are-refused',
      putRule(ruleId(2), { keywords: 'hotel' }),
    ],
    [
      'keyword-of-81-characters-is-refused',
      putRule(ruleId(2), { keywords: ['k'.repeat(81)] }),
    ],
    [
      'shop-id-that-is-not-an-id-is-refused',
      putRule(ruleId(2), { offer_id: 'not-an-id' }),
    ],
    ['flag-that-is-text-is-refused', putRule(ruleId(2), { is_active: 'no' })],
    [
      'extra-key-is-refused',
      putRule(ruleId(2), { reason: 'Synthetic reason' }),
    ],
    [
      'updated-rule-answers-with-the-clashes-it-now-has',
      putRule(ruleId(28), { keywords: ['hotel'], weight: 1 }),
      clashWorld,
    ],
    [
      'updated-rule-clashes-with-its-weight',
      putRule(ruleId(41), { is_active: true }),
      {
        world: {
          rules: [
            peerLow(),
            rule(41, offerId(2), {
              treatment: 'boost',
              keywords: ['low'],
              weight: 6,
              boost_weight: 6,
              createdAt: h(2),
              updatedAt: h(2),
            }),
          ],
        },
      },
    ],
    [
      'updated-rule-with-only-a-boost-weight-clashes-with-that-weight',
      putRule(ruleId(42), { is_active: true }),
      {
        world: {
          rules: [
            peerLow(),
            rule(42, offerId(2), {
              keywords: ['low'],
              boost_weight: 4,
              createdAt: h(2),
              updatedAt: h(2),
            }),
          ],
        },
      },
    ],
    [
      'updated-rule-with-a-null-boost-weight-clashes-with-weight-one',
      putRule(ruleId(43), { is_active: true }),
      {
        world: {
          rules: [
            peerLow(),
            rule(43, offerId(2), {
              treatment: 'boost',
              keywords: ['low'],
              boost_weight: null,
              createdAt: h(2),
              updatedAt: h(2),
            }),
          ],
        },
      },
    ],
    [
      'caller-with-no-subject-updates-the-rule-and-writes-no-audit-row',
      putRule(ruleId(2), { is_active: false }),
      { as: NO_SUBJECT },
    ],
    [
      'country-team-updates-a-rule-whose-shop-is-in-its-market',
      putRule(ruleId(1), { is_active: false }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-shop-is-in-another-market',
      putRule(ruleId(2), { is_active: false }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-that-is-gone',
      putRule(NO_RULE, { is_active: false }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-stored-shop-id-is-not-an-id',
      putRule(ruleId(6), { is_active: false }),
      { as: THAILAND },
    ],
    [
      'country-team-takes-a-rule-of-another-market-by-naming-its-own-shop',
      putRule(ruleId(2), { offer_id: String(offerId(1)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-new-shop-of-another-market',
      putRule(ruleId(1), { offer_id: String(offerId(2)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-new-worldwide-shop',
      putRule(ruleId(1), { offer_id: String(offerId(4)) }),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-rule',
      putRule(ruleId(1), { is_active: false }),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-updates-a-rule-of-a-worldwide-shop',
      putRule(ruleId(4), { is_active: false }),
      { as: REGION },
    ],
    [
      'rule-with-a-null-treatment-is-updated-and-clashes-as-a-boost',
      putRule(ruleId(44), { is_active: true }),
      {
        world: {
          rules: [
            peerLow(),
            rule(44, offerId(2), {
              treatment: null,
              keywords: ['low'],
              weight: 6,
              boost_weight: 6,
              createdAt: h(2),
              updatedAt: h(2),
            }),
          ],
        },
      },
    ],
    [
      'rule-with-no-shop-id-is-updated-and-checked-with-an-empty-shop-id',
      putRule(ruleId(45), { is_active: true }),
      {
        world: {
          rules: [
            without(
              rule(45, offerId(1), {
                treatment: 'boost',
                keywords: ['low'],
                weight: 6,
                boost_weight: 6,
                createdAt: h(2),
                updatedAt: h(2),
              }),
              'offer_id',
            ),
          ],
        },
      },
    ],
  ]);

// ---------------------------------------------------------------------------
// DELETE /admin/search/rules/:id
// ---------------------------------------------------------------------------
const delRule = (id: Types.ObjectId | string): RecordedRequest =>
  send('DELETE', `rules/${id}`);

const deleteRuleSteps = (): Step[] =>
  numbered(200, [
    [
      'delete-removes-the-rule-and-writes-an-audit-row-of-its-fields',
      delRule(ruleId(1)),
    ],
    [
      'delete-of-a-rule-that-is-gone-answers-success-and-writes-no-audit-row',
      delRule(NO_RULE),
    ],
    ['rule-id-that-is-not-an-id-is-refused', delRule('not-an-id')],
    [
      'caller-with-no-subject-deletes-the-rule-and-writes-no-audit-row',
      delRule(ruleId(1)),
      { as: NO_SUBJECT },
    ],
    [
      'country-team-deletes-a-rule-whose-shop-is-in-its-market',
      delRule(ruleId(1)),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-shop-is-in-another-market',
      delRule(ruleId(2)),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-that-is-gone',
      delRule(NO_RULE),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-stored-shop-id-is-not-an-id',
      delRule(ruleId(6)),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-of-a-worldwide-shop',
      delRule(ruleId(4)),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-rule',
      delRule(ruleId(1)),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-deletes-a-rule-of-a-worldwide-shop',
      delRule(ruleId(4)),
      { as: REGION },
    ],
  ]);

// ---------------------------------------------------------------------------
// GET /admin/search/boost-rules
// ---------------------------------------------------------------------------
const boostWorld: Opts = { world: { rules: boostRuleRows() } };

const listBoostSteps = (): Step[] =>
  numbered(230, [
    [
      'head-office-reads-boost-and-legacy-rules-heaviest-first',
      get('boost-rules'),
      boostWorld,
    ],
    [
      'viewer-reads-the-boost-rules',
      get('boost-rules'),
      { as: VIEWER, world: { rules: only(2) } },
    ],
    ['no-rules-is-an-empty-list', get('boost-rules'), { world: { rules: [] } }],
    [
      'country-team-th-reads-the-boost-rules-of-shops-in-its-market-and-worldwide-shops',
      get('boost-rules'),
      { as: THAILAND, world: { rules: boostRuleRows() } },
    ],
    [
      'country-team-vn-reads-the-boost-rules-of-shops-in-its-market-and-worldwide-shops',
      get('boost-rules'),
      { as: VIETNAM, world: { rules: boostRuleRows() } },
    ],
    [
      'country-with-no-market-reads-no-boost-rule-and-still-reads-the-shops',
      get('boost-rules'),
      { as: NO_COUNTRY, world: { rules: boostRuleRows() } },
    ],
    [
      'country-team-reads-no-shop-and-sees-no-boost-rule-whose-shop-id-is-not-an-id',
      get('boost-rules'),
      { as: THAILAND, world: { rules: [boostRuleRows()[8]] } },
    ],
    [
      'region-team-reads-the-boost-rules-of-its-region-and-worldwide-shops',
      get('boost-rules'),
      { as: REGION, world: { rules: boostRuleRows() } },
    ],
  ]);

// ---------------------------------------------------------------------------
// POST /admin/search/boost-rules
// ---------------------------------------------------------------------------
const newBoost = (more: Row = {}): RecordedRequest =>
  send(
    'POST',
    'boost-rules',
    defined({
      offer_id: String(offerId(1)),
      boost_weight: 4,
      ...more,
    }),
  );

const createBoostSteps = (): Step[] =>
  numbered(260, [
    [
      'boost-rule-with-every-field-is-stored-as-a-boost',
      newBoost({ reason: 'Synthetic reason', is_active: false }),
    ],
    [
      'boost-rule-with-a-shop-id-only-is-stored-with-the-defaults',
      newBoost({ boost_weight: undefined }),
    ],
    [
      'negative-boost-weight-fails-the-schema-and-answers-500',
      newBoost({ boost_weight: -5 }),
    ],
    [
      'head-office-may-point-a-boost-rule-at-text-that-is-not-an-id',
      newBoost({ offer_id: 'not-an-id' }),
    ],
    ['missing-shop-id-is-refused', newBoost({ offer_id: undefined })],
    ['shop-id-that-is-a-number-is-refused', newBoost({ offer_id: 5 })],
    ['boost-weight-that-is-text-is-refused', newBoost({ boost_weight: '4' })],
    ['reason-that-is-a-number-is-refused', newBoost({ reason: 5 })],
    ['flag-that-is-text-is-refused', newBoost({ is_active: 'yes' })],
    ['extra-key-is-refused', newBoost({ treatment: 'pinned' })],
    [
      'country-team-saves-a-boost-rule-for-a-shop-of-its-market',
      newBoost(),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-shop-of-another-market',
      newBoost({ offer_id: String(offerId(2)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-shop-that-is-gone',
      newBoost({ offer_id: String(NO_OFFER) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-text-that-is-not-a-shop-id',
      newBoost({ offer_id: 'not-an-id' }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-worldwide-shop',
      newBoost({ offer_id: String(offerId(4)) }),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-shop',
      newBoost(),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-saves-a-boost-rule-for-a-worldwide-shop',
      newBoost({ offer_id: String(offerId(4)) }),
      { as: REGION },
    ],
    [
      'head-office-empty-shop-id-fails-the-schema-and-answers-500',
      newBoost({ offer_id: '' }),
    ],
    [
      'country-team-is-refused-an-empty-shop-id',
      newBoost({ offer_id: '' }),
      { as: THAILAND },
    ],
  ]);

// ---------------------------------------------------------------------------
// PUT /admin/search/boost-rules/:id
// ---------------------------------------------------------------------------
const putBoost = (id: Types.ObjectId | string, body: Row): RecordedRequest =>
  send('PUT', `boost-rules/${id}`, body);

const updateBoostSteps = (): Step[] =>
  numbered(290, [
    [
      'shop-alone-moves-the-rule',
      putBoost(ruleId(2), { offer_id: String(offerId(3)) }),
    ],
    [
      'boost-weight-alone-sets-the-weight-too',
      putBoost(ruleId(2), { boost_weight: 6 }),
    ],
    [
      'reason-alone-is-stored',
      putBoost(ruleId(2), { reason: 'Synthetic reason' }),
    ],
    [
      'flag-alone-switches-the-rule-off',
      putBoost(ruleId(2), { is_active: false }),
    ],
    [
      'all-four-fields-change-together',
      putBoost(ruleId(2), {
        offer_id: String(offerId(3)),
        boost_weight: 8,
        reason: 'Synthetic reason',
        is_active: false,
      }),
    ],
    [
      'update-with-no-fields-changes-only-the-update-time',
      putBoost(ruleId(2), {}),
    ],
    [
      'boost-weight-of-zero-is-stored',
      putBoost(ruleId(2), { boost_weight: 0 }),
    ],
    [
      'unknown-rule-answers-an-empty-body-for-head-office',
      putBoost(NO_RULE, { boost_weight: 6 }),
    ],
    [
      'rule-id-that-is-not-an-id-is-refused',
      putBoost('not-an-id', { boost_weight: 6 }),
    ],
    [
      'pinned-rule-is-updated-through-the-boost-route',
      putBoost(ruleId(1), { boost_weight: 6 }),
    ],
    [
      'boost-weight-that-is-text-is-refused',
      putBoost(ruleId(2), { boost_weight: '6' }),
    ],
    ['reason-that-is-a-number-is-refused', putBoost(ruleId(2), { reason: 5 })],
    [
      'shop-id-that-is-a-number-is-refused',
      putBoost(ruleId(2), { offer_id: 5 }),
    ],
    ['flag-that-is-text-is-refused', putBoost(ruleId(2), { is_active: 'no' })],
    [
      'treatment-is-not-a-field-of-this-route',
      putBoost(ruleId(2), { treatment: 'pinned' }),
    ],
    [
      'empty-shop-id-is-stored-for-head-office',
      putBoost(ruleId(2), { offer_id: '' }),
    ],
    [
      'country-team-updates-a-rule-whose-shop-is-in-its-market',
      putBoost(ruleId(1), { boost_weight: 6 }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-shop-is-in-another-market',
      putBoost(ruleId(2), { boost_weight: 6 }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-that-is-gone',
      putBoost(NO_RULE, { boost_weight: 6 }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-stored-shop-id-is-not-an-id',
      putBoost(ruleId(6), { boost_weight: 6 }),
      { as: THAILAND },
    ],
    [
      'country-team-takes-a-rule-of-another-market-by-naming-its-own-shop',
      putBoost(ruleId(2), { offer_id: String(offerId(1)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-new-shop-of-another-market',
      putBoost(ruleId(1), { offer_id: String(offerId(2)) }),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-new-worldwide-shop',
      putBoost(ruleId(1), { offer_id: String(offerId(4)) }),
      { as: THAILAND },
    ],
    [
      'country-team-with-an-empty-shop-id-is-checked-against-the-stored-shop',
      putBoost(ruleId(1), { offer_id: '' }),
      { as: THAILAND },
    ],
    [
      'rule-id-that-is-not-an-id-is-refused-for-a-country-team',
      putBoost('not-an-id', { boost_weight: 6 }),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-rule',
      putBoost(ruleId(1), { boost_weight: 6 }),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-updates-a-rule-of-a-worldwide-shop',
      putBoost(ruleId(4), { boost_weight: 6 }),
      { as: REGION },
    ],
  ]);

// ---------------------------------------------------------------------------
// DELETE /admin/search/boost-rules/:id
// ---------------------------------------------------------------------------
const delBoost = (id: Types.ObjectId | string): RecordedRequest =>
  send('DELETE', `boost-rules/${id}`);

const deleteBoostSteps = (): Step[] =>
  numbered(330, [
    ['delete-removes-the-rule-and-writes-no-audit-row', delBoost(ruleId(2))],
    ['delete-of-a-rule-that-is-gone-answers-success', delBoost(NO_RULE)],
    ['rule-id-that-is-not-an-id-is-refused', delBoost('not-an-id')],
    ['pinned-rule-is-deleted-through-the-boost-route', delBoost(ruleId(1))],
    [
      'country-team-deletes-a-rule-whose-shop-is-in-its-market',
      delBoost(ruleId(1)),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-shop-is-in-another-market',
      delBoost(ruleId(2)),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-that-is-gone',
      delBoost(NO_RULE),
      { as: THAILAND },
    ],
    [
      'country-team-is-refused-a-rule-whose-stored-shop-id-is-not-an-id',
      delBoost(ruleId(6)),
      { as: THAILAND },
    ],
    [
      'rule-id-that-is-not-an-id-is-refused-for-a-country-team',
      delBoost('not-an-id'),
      { as: THAILAND },
    ],
    [
      'country-with-no-market-is-refused-every-rule',
      delBoost(ruleId(1)),
      { as: NO_COUNTRY },
    ],
    [
      'region-team-deletes-a-rule-of-a-worldwide-shop',
      delBoost(ruleId(4)),
      { as: REGION },
    ],
  ]);

describePg('admin search rules, recorded responses (postgres, #6424)', () => {
  jest.setTimeout(180_000);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let rulesAdapter: PostgresSearchRulesAdapter;
  let termsAdapter: PostgresSearchTermsAdapter;
  let activityAdapter: PostgresAdminActivityAdapter;
  const replayed = new Set<string>();
  const dir = path.join(
    __dirname,
    '../../test-support/recorded/admin-search-rules',
  );
  const replay = (name: string, req: RecordedRequest) =>
    replayAdminF7Http(app, dir, name, req, replayed, {
      ignoreEtag: true,
      ignoreVersionKey: true,
    });

  beforeAll(async () => {
    jest.useFakeTimers({
      now: STEP_BASE,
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
    ctx = await startAdminF7Pg('admin-search-rules');
    rulesAdapter = new PostgresSearchRulesAdapter(ctx.db, ctx.schema);
    termsAdapter = new PostgresSearchTermsAdapter(ctx.db, ctx.schema);
    activityAdapter = new PostgresAdminActivityAdapter(ctx.db, ctx.schema);
    const scopeAdapter = new PostgresAdminScopeAdapter(ctx.db, ctx.schema);
    const rolesAdapter = new PostgresAdminRolesAdapter(ctx.db, ctx.schema);
    const countriesAdapter = new PostgresCountriesAdapter(ctx.db, ctx.schema);
    const accountsAdapter = new PostgresAdminAccountsAdapter(
      ctx.pool,
      ctx.schema,
    );

    const mod = await Test.createTestingModule({
      controllers: [SearchController],
      providers: [
        SearchService,
        { provide: SearchRulesPort, useValue: rulesAdapter },
        { provide: SearchTermsPort, useValue: termsAdapter },
        AdminActivityService,
        { provide: AdminActivityPort, useValue: activityAdapter },
        AdminScopeService,
        { provide: AdminScopePort, useValue: scopeAdapter },
        AdminRoleService,
        { provide: AdminRolesPort, useValue: rolesAdapter },
        CountriesService,
        { provide: CountriesPort, useValue: countriesAdapter },
        { provide: AdminAccountsPort, useValue: accountsAdapter },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate(context: {
          switchToHttp: () => {
            getRequest: () => { user?: Record<string, unknown> };
          };
        }) {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .compile();

    app = mod.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();
    pinObjectIds();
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

  /** The seeds, or the rows a step names instead. Run before every step. */
  async function seed(more: World, name: string): Promise<void> {
    await truncateAdminF7Tables(ctx, [
      'offers',
      'search_boost_rules',
      'admin_activity_events',
    ]);
    const offerRows = more.offers ?? offers();
    let seq = 0;
    for (const o of offerRows) {
      seq += 1;
      await insertAdminF7OfferRow(ctx, o as Record<string, unknown>, seq);
    }
    const rulesTbl = pgTable('search_boost_rules', ctx.schema);
    for (const r of more.rules ?? rules()) {
      const cleanDoc: Row = {};
      for (const [k, v] of Object.entries(r)) {
        if (v !== undefined) {
          if (
            (k === 'createdAt' || k === 'updatedAt') &&
            typeof v === 'string' &&
            !Number.isNaN(Date.parse(v))
          ) {
            cleanDoc[k] = new Date(v);
          } else {
            cleanDoc[k] = v;
          }
        }
      }
      const e = encodeSearchRuleRow(cleanDoc);
      await ctx.db.execute(
        pgSql`INSERT INTO ${rulesTbl} (
            id, offer_id, offer_id_kind, offer_id_raw,
            treatment, treatment_text, keywords, keywords_raw,
            weight, weight_kind, weight_raw, boost_weight, reason,
            is_active, is_active_raw, created_at, updated_at,
            stored_null_keys, extra
          ) VALUES (
            ${e.id}, ${e.offerIdCol}, ${e.offerIdKind}, ${e.offerIdRaw === null ? null : JSON.stringify(e.offerIdRaw)}::jsonb,
            ${e.treatmentCol}, ${e.treatmentText}, ${e.keywordsCol}, ${e.keywordsRaw === null ? null : JSON.stringify(e.keywordsRaw)}::jsonb,
            ${e.weightCol}, ${e.weightKind}, ${e.weightRaw === null ? null : JSON.stringify(e.weightRaw)}::jsonb, ${e.boostWeightCol}, ${e.reasonCol},
            ${e.isActiveCol}, ${e.isActiveRaw === null ? null : JSON.stringify(e.isActiveRaw)}::jsonb,
            ${e.createdAtIso}::timestamptz, ${e.updatedAtIso}::timestamptz,
            ${e.nullKeys}, ${JSON.stringify(e.extra)}::jsonb
          )`,
      );
    }
    pinObjectIds();
    setStepClock(name, STEP_BASE);
  }

  async function runStep(
    name: string,
    request: RecordedRequest,
    opts: Opts = {},
  ): Promise<void> {
    await seed(opts.world ?? {}, name);
    await asCaller(caller, opts.as ?? {}, async () => {
      const go = () => replay(name, request);
      await (opts.around ? opts.around(go) : go());
    });
  }

  const steps = (list: Step[]) =>
    list.forEach(([name, request, opts]) =>
      it(name, () => runStep(name, request, opts)),
    );

  /** A port method fails on the listed 1-based calls of the step. */
  const failPort = <T extends object>(
    target: () => T,
    method: keyof T & string,
    calls: number[],
  ): Around =>
    failing(() => {
      const obj = target();
      const orig = obj[method] as (...args: unknown[]) => Promise<unknown>;
      let count = 0;
      const spy = jest.spyOn(obj, method as never).mockImplementation(((
        ...args: unknown[]
      ) => {
        count += 1;
        if (calls.includes(count)) {
          return Promise.reject(new Error('synthetic store failure'));
        }
        return orig.apply(obj, args);
      }) as never);
      return spy;
    });

  /** Store failures: each fails ONE call of the step by name. */
  const failureSteps = (): Step[] =>
    numbered(400, [
      [
        'rule-list-read-fails-and-answers-500',
        get('rules'),
        { around: failPort(() => rulesAdapter, 'listRules', [1]) },
      ],
      [
        'shop-read-of-the-rule-list-fails-and-answers-500',
        get('rules'),
        {
          around: failPort(
            () => rulesAdapter,
            'offersWithNamesAndMarkets',
            [1],
          ),
        },
      ],
      [
        'clash-check-rule-read-fails-and-answers-500',
        clash(),
        { around: failPort(() => rulesAdapter, 'activeRules', [1]) },
      ],
      [
        'clash-check-shop-read-fails-and-answers-500',
        clash(),
        { around: failPort(() => rulesAdapter, 'offerNames', [1]) },
      ],
      [
        'clash-check-shop-access-read-fails-for-a-country-team',
        clash(),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
      [
        'create-rule-save-fails-and-nothing-is-written',
        newRule(),
        { around: failPort(() => rulesAdapter, 'addRule', [1]) },
      ],
      [
        'create-rule-audit-write-fails-and-the-rule-stays-saved',
        newRule(),
        { around: failPort(() => activityAdapter, 'insertChange', [1]) },
      ],
      [
        'create-rule-clash-rule-read-fails-after-the-save-and-the-rule-stays-saved',
        newRule(),
        { around: failPort(() => rulesAdapter, 'activeRules', [1]) },
      ],
      [
        'create-rule-clash-shop-read-fails-after-the-save-and-the-rule-stays-saved',
        newRule(),
        { around: failPort(() => rulesAdapter, 'offerNames', [1]) },
      ],
      [
        'create-rule-shop-access-read-fails-for-a-country-team',
        newRule(),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
      [
        'create-rule-clash-access-read-fails-after-the-save-for-a-country-team',
        newRule(),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [2]),
        },
      ],
      [
        'update-rule-first-read-fails-and-nothing-is-written',
        putRule(ruleId(2), { is_active: false }),
        { around: failPort(() => rulesAdapter, 'rule', [1]) },
      ],
      [
        'update-rule-write-fails-and-no-audit-row-is-written',
        putRule(ruleId(2), { is_active: false }),
        { around: failPort(() => rulesAdapter, 'updateRule', [1]) },
      ],
      [
        'update-rule-audit-write-fails-and-the-update-stays',
        putRule(ruleId(2), { is_active: false }),
        { around: failPort(() => activityAdapter, 'insertChange', [1]) },
      ],
      [
        'update-rule-clash-rule-read-fails-after-the-update-and-the-update-stays',
        putRule(ruleId(2), { is_active: false }),
        { around: failPort(() => rulesAdapter, 'activeRules', [1]) },
      ],
      [
        'update-rule-clash-shop-read-fails-after-the-update-and-the-update-stays',
        putRule(ruleId(2), { is_active: false }),
        { around: failPort(() => rulesAdapter, 'offerNames', [1]) },
      ],
      [
        'update-rule-stored-shop-read-fails-for-a-country-team',
        putRule(ruleId(1), { is_active: false }),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'ruleOfferId', [1]),
        },
      ],
      [
        'update-rule-shop-access-read-fails-for-a-country-team',
        putRule(ruleId(1), { is_active: false }),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
      [
        'update-rule-first-rule-read-after-the-access-check-fails-for-a-country-team',
        putRule(ruleId(1), { is_active: false }),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'rule', [1]),
        },
      ],
      [
        'update-rule-clash-access-read-fails-after-the-update-for-a-country-team',
        putRule(ruleId(1), { is_active: false }),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [2]),
        },
      ],
      [
        'delete-rule-first-read-fails-and-nothing-is-deleted',
        delRule(ruleId(1)),
        { around: failPort(() => rulesAdapter, 'rule', [1]) },
      ],
      [
        'delete-rule-delete-fails-and-no-audit-row-is-written',
        delRule(ruleId(1)),
        { around: failPort(() => rulesAdapter, 'deleteRule', [1]) },
      ],
      [
        'delete-rule-audit-write-fails-and-the-rule-stays-deleted',
        delRule(ruleId(1)),
        { around: failPort(() => activityAdapter, 'insertChange', [1]) },
      ],
      [
        'delete-rule-stored-shop-read-fails-for-a-country-team',
        delRule(ruleId(1)),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'ruleOfferId', [1]),
        },
      ],
      [
        'delete-rule-shop-access-read-fails-for-a-country-team',
        delRule(ruleId(1)),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
      [
        'delete-rule-first-rule-read-after-the-access-check-fails-for-a-country-team',
        delRule(ruleId(1)),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'rule', [1]),
        },
      ],
      [
        'boost-list-read-fails-and-answers-500',
        get('boost-rules'),
        { around: failPort(() => rulesAdapter, 'listBoostRules', [1]) },
      ],
      [
        'boost-list-shop-read-fails-for-a-country-team',
        get('boost-rules'),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarketsOf', [1]),
        },
      ],
      [
        'create-boost-rule-save-fails-and-nothing-is-written',
        newBoost(),
        { around: failPort(() => rulesAdapter, 'addRule', [1]) },
      ],
      [
        'create-boost-rule-shop-access-read-fails-for-a-country-team',
        newBoost(),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
      [
        'update-boost-rule-write-fails-and-nothing-is-written',
        putBoost(ruleId(2), { boost_weight: 6 }),
        { around: failPort(() => rulesAdapter, 'updateRule', [1]) },
      ],
      [
        'update-boost-rule-stored-shop-read-fails-for-a-country-team',
        putBoost(ruleId(1), { boost_weight: 6 }),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'ruleOfferId', [1]),
        },
      ],
      [
        'update-boost-rule-shop-access-read-fails-for-a-country-team',
        putBoost(ruleId(1), { boost_weight: 6 }),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
      [
        'delete-boost-rule-delete-fails-and-the-rule-stays',
        delBoost(ruleId(2)),
        { around: failPort(() => rulesAdapter, 'deleteRule', [1]) },
      ],
      [
        'delete-boost-rule-stored-shop-read-fails-for-a-country-team',
        delBoost(ruleId(1)),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'ruleOfferId', [1]),
        },
      ],
      [
        'delete-boost-rule-shop-access-read-fails-for-a-country-team',
        delBoost(ruleId(1)),
        {
          as: THAILAND,
          around: failPort(() => rulesAdapter, 'offerMarkets', [1]),
        },
      ],
    ]);

  /** A competitor writes between a read and the write that follows it. */
  const raceSteps = (): Step[] =>
    numbered(440, [
      [
        'rule-deleted-between-the-read-and-the-update-answers-an-empty-body-and-writes-no-audit-row',
        putRule(ruleId(2), { is_active: false }),
        {
          around: async (go) => {
            const orig = rulesAdapter.updateRule.bind(rulesAdapter);
            let fired = false;
            const spy = jest
              .spyOn(rulesAdapter, 'updateRule')
              .mockImplementation(async (id, patch) => {
                if (!fired) {
                  fired = true;
                  const rulesTbl = pgTable('search_boost_rules', ctx.schema);
                  await ctx.db.execute(
                    pgSql`DELETE FROM ${rulesTbl} WHERE id = ${hexOf(ruleId(2))}`,
                  );
                }
                return orig(id, patch);
              });
            try {
              await go();
            } finally {
              spy.mockRestore();
            }
          },
        },
      ],
    ]);

  assertUniqueNumbers(
    [
      ...gateSteps(),
      ...customWithoutStep(),
      ...listRuleSteps(),
      ...clashSteps(),
      ...createRuleSteps(),
      ...updateRuleSteps(),
      ...deleteRuleSteps(),
      ...listBoostSteps(),
      ...createBoostSteps(),
      ...updateBoostSteps(),
      ...deleteBoostSteps(),
      ...failureSteps(),
      ...raceSteps(),
    ].map(([name]) => name),
  );

  describe('role gate', () => {
    steps(gateSteps());
    steps(customWithoutStep());
  });
  describe('GET rules', () => steps(listRuleSteps()));
  describe('POST rules/clash-check', () => steps(clashSteps()));
  describe('POST rules', () => steps(createRuleSteps()));
  describe('PUT rules/:id', () => steps(updateRuleSteps()));
  describe('DELETE rules/:id', () => steps(deleteRuleSteps()));
  describe('GET boost-rules', () => steps(listBoostSteps()));
  describe('POST boost-rules', () => steps(createBoostSteps()));
  describe('PUT boost-rules/:id', () => steps(updateBoostSteps()));
  describe('DELETE boost-rules/:id', () => steps(deleteBoostSteps()));
  describe('store failures', () => steps(failureSteps()));
  describe('races', () => steps(raceSteps()));
});
