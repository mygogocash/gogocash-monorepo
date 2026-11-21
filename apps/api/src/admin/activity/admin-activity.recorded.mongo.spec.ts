import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  RECORDING_ADMIN,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import { AdminActivityEvent } from './schemas/admin-activity-event.schema';
import {
  FAR_EXPIRY,
  activityRow,
  actorId,
  brandId,
  entityId,
  seededAt,
  useActivityRoutes,
  withEnv,
} from './testing/activity-recording-kit';

/**
 * #6402 Part 2: what the two admin audit-log routes answer, recorded on
 * today's code before Part 3 moves the ten calls of `admin-activity.service.ts`
 * behind the data-access layer:
 * - `GET /admin/activity` (`AdminActivityController.list`, viewer and up, a
 *   WebMCP read with its budget) -> `AdminActivityService.list`;
 * - `GET /admin/activity/export` (support and up, 10 a minute) ->
 *   `AdminActivityService.exportCsv`, then the `activity.exported` access log
 *   through `appendRead`, then the CSV.
 * The service calls no route reaches are in
 * `admin-activity-calls.recorded.mongo.spec.ts`, and the controller without
 * the scope service in `admin-activity-without-scope.recorded.mongo.spec.ts`.
 *
 * The app, the step runner and the effects each step keeps are in
 * `testing/activity-recording-kit.ts`. Every caller is the recording head
 * office Super Admin unless a step says otherwise.
 *
 * THE WORLD. One set of synthetic rows, inserted in the order below, serves
 * every list and export step but the combined filters and the export's cap
 * (worlds of their own, below), so each row is a decoy for every step it
 * does not belong to. Every row has a time of its own, so no two rows of one
 * answer tie on `occurred_at`. Ids of one kind sort by their number: the
 * unknown-id probes use number 0, below every stored id, and each filtered id
 * (2) has stored ids on both sides (1 and 3), so a filter widened to a range
 * changes an answer. In each group a twin decoy of another id, ten minutes
 * newer than its target, is stored BEFORE the target, so a dropped filter
 * puts it first in the answer.
 * The decoys, by clause:
 * - `actor_id` A2: rows of A1 and A3 (A3's twin of an A2 row first);
 * - `action` `brand.updated`: `brand.created` and `brand.versioned` rows on
 *   either side, and `offer.*` rows;
 * - a read action: the other read action stored;
 * - `entity_type` `brand`: `offer`, `user`, `admin_activity` and a
 *   `synthetic.needle` type;
 * - `entity_id` E2 (`$or` of the row and `metadata.subject_ids`): a row of E2
 *   whose subjects lack E2 (branch 1 only), a row of E1 whose subjects hold E2
 *   (branch 2 only), a row of E1 and a twin of E3, neither holding E2, and a
 *   read row of E2;
 * - `brand_id` B2 (`$or` of the brand row, `metadata.brand_id` and
 *   `metadata.subject_ids`): one row per branch that matches through it alone,
 *   a programme row whose `entity_id` is B2 (branch 1 needs the brand type),
 *   brand rows of B1 and B3, a `metadata.brand_id` of B3, subjects of B3, and
 *   a read row whose subjects hold B2;
 * - `search` `Synthetic.Needle` (`$or` of summary, label and action, as
 *   literal text in any case): one row per field, each lacking the needle in
 *   the other two, a summary with `Synthetic Needle` (a space where the dot
 *   is, which an unescaped pattern would match) and the needle in
 *   `entity_type`, which is not searched;
 * - `from` and `to`: rows at each bound, 1 ms outside each and between;
 * - reads: read rows in most groups, an explicit `access_kind: 'write'` row;
 * - `metadata.market` (`$in` the caller's countries): TH, VN, PH, LA (the
 *   region `sea` is those four), MY (outside it), both TH and VN, MY and VN,
 *   a lower-case `th`, and rows with no market.
 * The combined filters have a world of their own (`combinedWorld`): one
 * target and, per clause, a row that differs from it in that clause alone.
 * The export's cap steps store 10,001 and 10,000 rows every export matches
 * (`manyRows`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const THAILAND_AND_VIETNAM = {
  scope: { kind: 'country', countryCodes: ['TH', 'VN'] },
};
const SOUTHEAST_ASIA = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };

const A0 = actorId(0);
const A1 = actorId(1);
const A2 = actorId(2);
const A3 = actorId(3);
const B0 = brandId(0);
const B1 = brandId(1);
const B2 = brandId(2);
const B3 = brandId(3);
const E0 = entityId(0);
const E1 = entityId(1);
const E2 = entityId(2);
const E3 = entityId(3);
const NEEDLE = 'Synthetic.Needle';

const ADMIN_1 = {
  actor_type: 'admin',
  actor_id: A1,
  actor_label: 'Synthetic Admin 1',
};
const ADMIN_2 = {
  actor_type: 'admin',
  actor_id: A2,
  actor_label: 'Synthetic Admin 2',
};
const ADMIN_3 = {
  actor_type: 'admin',
  actor_id: A3,
  actor_label: 'Synthetic Admin 3',
};
const READ = { access_kind: 'read', expire_at: FAR_EXPIRY };

/** The rows every list and export step starts from, in insertion order. */
function world(): Row[] {
  return [
    // The entity group (entity_id E2).
    activityRow(1, {
      occurred_at: seededAt(110),
      ...ADMIN_3,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: E3,
      summary: 'Updated Synthetic Programme 3',
      metadata: { market: 'VN', subject_ids: [E1, E3] },
    }),
    activityRow(2, {
      occurred_at: seededAt(100),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: E2,
      summary: 'Updated Synthetic Programme 2',
      metadata: { market: 'TH', subject_ids: [E3] },
    }),
    activityRow(3, {
      occurred_at: seededAt(120),
      ...ADMIN_1,
      action: 'offer.paused',
      entity_type: 'offer',
      entity_id: E1,
      summary: 'Paused Synthetic Programme 1',
      metadata: {
        market: 'TH',
        subject_ids: [E2],
        changes: [{ field: 'status', from: 'active', to: 'paused' }],
      },
    }),
    activityRow(4, {
      occurred_at: seededAt(130),
      ...ADMIN_2,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: E1,
      summary: 'Updated Synthetic Programme 1',
      metadata: { market: 'MY', subject_ids: [E1] },
    }),
    activityRow(5, {
      occurred_at: seededAt(140),
      ...ADMIN_1,
      action: 'member.lookup_viewed',
      entity_type: 'user',
      entity_id: E2,
      summary: 'Looked up a member',
      metadata: {
        result_count: 1,
        query_kind: 'objectid',
        query_len: 24,
        subject_ids: [E2],
        market: 'TH',
      },
      ...READ,
      via: 'webmcp',
    }),
    // The brand group (brand_id B2).
    activityRow(6, {
      occurred_at: seededAt(210),
      ...ADMIN_3,
      action: 'brand.updated',
      entity_type: 'brand',
      entity_id: B3,
      summary: 'Updated Synthetic Brand 3',
      metadata: {
        market: 'VN',
        changes: [
          {
            field: 'name',
            from: 'Synthetic Brand Three',
            to: 'Synthetic Brand 3',
          },
        ],
      },
    }),
    activityRow(7, {
      occurred_at: seededAt(200),
      ...ADMIN_1,
      action: 'brand.updated',
      entity_type: 'brand',
      entity_id: B2,
      summary: 'Updated Synthetic Brand 2',
      metadata: {
        market: 'TH',
        changes: [
          {
            field: 'logo',
            from: null,
            to: 'https://media.example.invalid/brands/2/logo.png',
          },
        ],
      },
    }),
    activityRow(8, {
      occurred_at: seededAt(220),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: B2,
      summary: 'Updated a programme stored under a brand id',
      metadata: { market: 'TH' },
    }),
    activityRow(9, {
      occurred_at: seededAt(230),
      ...ADMIN_2,
      action: 'brand.created',
      entity_type: 'brand',
      entity_id: B1,
      summary: 'Created Synthetic Brand 1',
      metadata: { market: 'TH' },
    }),
    activityRow(10, {
      occurred_at: seededAt(240),
      ...ADMIN_2,
      action: 'offer.created',
      entity_type: 'offer',
      entity_id: entityId(7),
      summary: 'Created Synthetic Programme 7',
      metadata: { market: 'VN', brand_id: B2 },
    }),
    activityRow(11, {
      occurred_at: seededAt(250),
      ...ADMIN_2,
      action: 'offer.created',
      entity_type: 'offer',
      entity_id: entityId(8),
      summary: 'Created Synthetic Programme 8',
      metadata: { market: 'VN', brand_id: B3 },
    }),
    activityRow(12, {
      occurred_at: seededAt(260),
      ...ADMIN_3,
      action: 'offer.linked',
      entity_type: 'offer',
      entity_id: entityId(9),
      summary: 'Linked Synthetic Programme 9',
      metadata: { market: 'MY', brand_id: B1, subject_ids: [B2, entityId(9)] },
    }),
    activityRow(13, {
      occurred_at: seededAt(270),
      ...ADMIN_3,
      action: 'offer.linked',
      entity_type: 'offer',
      entity_id: entityId(10),
      summary: 'Linked Synthetic Programme 10',
      metadata: { market: 'MY', brand_id: B1, subject_ids: [B3] },
    }),
    activityRow(14, {
      occurred_at: seededAt(280),
      ...ADMIN_1,
      action: 'universal_search.viewed',
      entity_type: 'admin_activity',
      summary: 'Searched orders, records, claims and members',
      metadata: {
        result_count: 1,
        query_kind: 'text',
        query_len: 9,
        subject_ids: [B2],
      },
      ...READ,
    }),
    // The search group (Synthetic.Needle).
    activityRow(15, {
      occurred_at: seededAt(310),
      ...ADMIN_3,
      action: 'brand.updated',
      entity_type: 'brand',
      entity_id: B3,
      summary: 'Checked the Synthetic Needle twin',
      metadata: { market: 'TH' },
    }),
    activityRow(16, {
      occurred_at: seededAt(300),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: E2,
      summary: 'Moved the SYNTHETIC.NEEDLE row',
      metadata: { market: 'TH' },
    }),
    activityRow(17, {
      occurred_at: seededAt(320),
      actor_type: 'admin',
      actor_id: A2,
      actor_label: 'synthetic.needle@example.invalid',
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: entityId(11),
      summary: 'Updated Synthetic Programme 11',
      metadata: { market: 'TH' },
    }),
    activityRow(18, {
      occurred_at: seededAt(330),
      actor_type: 'system',
      action: 'synthetic.needle.checked',
      entity_type: 'offer',
      entity_id: entityId(12),
      summary: 'Checked Synthetic Programme 12',
      metadata: { market: 'VN' },
    }),
    activityRow(19, {
      occurred_at: seededAt(340),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'synthetic.needle',
      entity_id: entityId(13),
      summary: 'Updated Synthetic Programme 13',
      metadata: { market: 'TH' },
    }),
    // The actor and action group.
    activityRow(20, {
      occurred_at: seededAt(410),
      ...ADMIN_3,
      action: 'brand.versioned',
      entity_type: 'brand',
      entity_id: B1,
      summary: 'Versioned Synthetic Brand 1',
      metadata: { market: 'TH' },
    }),
    activityRow(21, {
      occurred_at: seededAt(400),
      ...ADMIN_2,
      action: 'brand.versioned',
      entity_type: 'brand',
      entity_id: B1,
      summary: 'Versioned Synthetic Brand 1 again',
      metadata: { market: 'TH' },
    }),
    activityRow(22, {
      occurred_at: seededAt(500),
      ...ADMIN_2,
      action: 'activity.exported',
      entity_type: 'admin_activity',
      summary: 'Exported Platform activity',
      metadata: { result_count: 12, query_kind: 'text', query_len: 6 },
      ...READ,
    }),
    // The time group: the window is minutes 600 to 700.
    activityRow(23, {
      occurred_at: seededAt(600, -1),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: entityId(20),
      summary: 'One millisecond before the window',
      metadata: { market: 'TH' },
    }),
    activityRow(24, {
      occurred_at: seededAt(600),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: entityId(21),
      summary: 'At the start of the window',
      metadata: { market: 'TH' },
    }),
    activityRow(25, {
      occurred_at: seededAt(650),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: entityId(22),
      summary: 'Inside the window',
      metadata: { market: 'TH' },
    }),
    activityRow(26, {
      occurred_at: seededAt(660),
      ...ADMIN_1,
      action: 'member.lookup_viewed',
      entity_type: 'user',
      entity_id: entityId(23),
      summary: 'Looked up a member inside the window',
      metadata: { result_count: 1, query_kind: 'email', query_len: 26 },
      ...READ,
    }),
    activityRow(27, {
      occurred_at: seededAt(700),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: entityId(24),
      summary: 'At the end of the window',
      metadata: { market: 'TH' },
    }),
    activityRow(28, {
      occurred_at: seededAt(700, 1),
      ...ADMIN_1,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: entityId(25),
      summary: 'One millisecond after the window',
      metadata: { market: 'TH' },
    }),
    // What a row's metadata can hold, and the markets.
    activityRow(29, {
      occurred_at: seededAt(800),
      ...ADMIN_2,
      action: 'transfer.marked_paid',
      entity_type: 'transfer',
      entity_id: entityId(30),
      summary: 'Marked a synthetic transfer paid',
      metadata: {
        market: 'TH',
        slip_file: 'slips/synthetic-1.png',
        previous_slip_file: 'slips/synthetic-0.png',
        return_evidence_file: 'evidence/synthetic-1.pdf',
        amount: 120.5,
        currency: 'THB',
      },
    }),
    activityRow(30, {
      occurred_at: seededAt(810),
      ...ADMIN_2,
      action: 'fee.updated',
      entity_type: 'fee',
      summary: 'Changed the synthetic fee',
      metadata: { from: 1, to: 2, market: 'VN' },
    }),
    activityRow(31, {
      occurred_at: seededAt(820),
      ...ADMIN_3,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(31),
      summary: 'Changed a synthetic campaign',
      metadata: {
        market: ['TH', 'VN'],
        status_before: 'draft',
        status: 'live',
        from_rate: 1.5,
        to_rate: 2,
        previous: { ends_at: '2026-10-31', market: 'MY' },
        ends_at: '2026-11-30',
        changes_note: 'kept as it is',
      },
    }),
    activityRow(32, {
      occurred_at: seededAt(830),
      ...ADMIN_3,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(32),
      summary: 'A legacy row with null metadata',
      metadata: null,
    }),
    activityRow(33, {
      occurred_at: seededAt(840),
      ...ADMIN_3,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(33),
      summary: 'A legacy row with text metadata',
      metadata: 'legacy text',
    }),
    activityRow(34, {
      occurred_at: seededAt(850),
      ...ADMIN_3,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(34),
      summary: 'A legacy row with list metadata',
      metadata: ['legacy', 'list'],
    }),
    activityRow(35, {
      occurred_at: seededAt(860),
      ...ADMIN_3,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(35),
      summary: 'A legacy row with no metadata',
    }),
    activityRow(36, {
      occurred_at: seededAt(870),
      ...ADMIN_2,
      action: 'campaign.paused',
      entity_type: 'campaign',
      entity_id: entityId(36),
      summary: 'Paused a campaign in two markets',
      metadata: {
        market: ['MY', 'VN'],
        changes: [
          { field: 'rate', from: 1.5, to: 2, from_unit: '%', to_unit: '%' },
          { field: 'same', from: 'a', to: 'a' },
          { field: 'cap', country: 'MY', from: 100, to: 200 },
          'not a change',
          { from: 'no field', to: 'none' },
        ],
      },
      access_kind: 'write',
    }),
    activityRow(37, {
      occurred_at: seededAt(880),
      actor_type: 'customer',
      actor_id: entityId(40),
      action: 'claim.submitted',
      entity_type: 'claim',
      entity_id: entityId(41),
      summary: 'A member sent a synthetic claim',
      metadata: { market: 'th' },
    }),
    activityRow(38, {
      occurred_at: seededAt(890),
      ...ADMIN_2,
      action: 'member.lookup_viewed',
      entity_type: 'user',
      entity_id: entityId(42),
      summary: 'Looked up a member in Thailand',
      metadata: {
        result_count: 1,
        query_kind: 'phone',
        query_len: 10,
        market: 'TH',
      },
      ...READ,
    }),
    activityRow(39, {
      occurred_at: seededAt(900),
      actor_type: 'system',
      action: 'campaign.ended',
      entity_type: 'campaign',
      entity_id: entityId(36),
      summary: 'A synthetic campaign ended on its own',
      metadata: { market: 'MY' },
    }),
    activityRow(40, {
      occurred_at: seededAt(910),
      ...ADMIN_1,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(37),
      summary: 'Changed a campaign in the Philippines',
      metadata: { market: 'PH' },
    }),
    activityRow(41, {
      occurred_at: seededAt(920),
      ...ADMIN_1,
      action: 'campaign.updated',
      entity_type: 'campaign',
      entity_id: entityId(38),
      summary: 'Changed a campaign in Laos',
      metadata: { market: 'LA' },
    }),
  ];
}

/**
 * The combined filters: one target, and per clause a row that differs from
 * it in that clause alone (the time, the actor, the action, the type, the
 * subject, the search text, the market and the read kind).
 */
function combinedWorld(): Row[] {
  const target = {
    occurred_at: seededAt(1000),
    ...ADMIN_2,
    action: 'offer.updated',
    entity_type: 'offer',
    entity_id: entityId(50),
    summary: 'Moved the synthetic.needle programme',
    metadata: { market: 'TH', subject_ids: [E2] },
  };
  return [
    activityRow(101, {
      ...target,
      occurred_at: seededAt(1061),
      summary: 'Moved the synthetic.needle programme after the window',
    }),
    activityRow(102, { ...target, occurred_at: seededAt(1001), ...ADMIN_1 }),
    activityRow(103, {
      ...target,
      occurred_at: seededAt(1002),
      action: 'offer.paused',
    }),
    activityRow(104, {
      ...target,
      occurred_at: seededAt(1003),
      entity_type: 'brand',
    }),
    activityRow(105, {
      ...target,
      occurred_at: seededAt(1004),
      entity_id: entityId(51),
      metadata: { market: 'TH', subject_ids: [E3] },
    }),
    activityRow(106, {
      ...target,
      occurred_at: seededAt(1005),
      summary: 'Moved the synthetic programme',
    }),
    activityRow(107, {
      ...target,
      occurred_at: seededAt(1006),
      metadata: { market: 'VN', subject_ids: [E2] },
    }),
    activityRow(108, { ...target, occurred_at: seededAt(1007), ...READ }),
    activityRow(109, target),
    activityRow(110, {
      ...target,
      occurred_at: seededAt(939),
      summary: 'Moved the synthetic.needle programme before the window',
    }),
  ];
}

/** `count` rows every export matches, a millisecond apart. */
function manyRows(count: number, first = 1000): Row[] {
  return Array.from({ length: count }, (_, i) =>
    activityRow(first + i, {
      occurred_at: seededAt(0, i),
      actor_type: 'system',
      action: 'offer.synced',
      entity_type: 'offer',
      summary: 'Synced',
      metadata: {},
    }),
  );
}

/** A path with its query, each value encoded. */
function path(base: string, query: Record<string, string> = {}): string {
  const pairs = Object.entries(query).map(
    ([key, value]) => `${key}=${encodeURIComponent(value)}`,
  );
  return pairs.length > 0 ? `${base}?${pairs.join('&')}` : base;
}

const list = (query: Record<string, string> = {}): RecordedRequest => ({
  method: 'GET',
  path: path('/admin/activity', query),
});
const exported = (query: Record<string, string> = {}): RecordedRequest => ({
  method: 'GET',
  path: path('/admin/activity/export', query),
});
const AGENT = { 'x-admin-agent': 'webmcp' };

describeLocalMongo('admin audit log routes, recorded (#6402 Part 2)', () => {
  jest.setTimeout(180_000);
  const { step, failOn, refusing, after, storedBefore } = useActivityRoutes(
    'admin-activity',
    baseMongoUri!,
    caller,
    world,
  );

  // The list: what it shows by default, reads, pages.
  step('100-the-default-list-is-newest-first-without-reads', list());
  step(
    '101-include-reads-true-lists-reads-too',
    list({ include_reads: 'true' }),
  );
  step(
    '102-include-reads-false-leaves-reads-out',
    list({ include_reads: 'false' }),
  );
  step(
    '103-include-reads-1-is-not-true-and-leaves-reads-out',
    list({ include_reads: '1' }),
  );
  step('104-page-2-of-5-skips-the-first-5', list({ page: '2', limit: '5' }));
  step(
    '105-the-last-page-holds-what-is-left',
    list({ page: '4', limit: '10' }),
  );
  step(
    '106-a-page-past-the-end-is-empty-and-keeps-the-total',
    list({ page: '50', limit: '10' }),
  );
  step(
    '107-limit-100-is-the-largest-page',
    list({ limit: '100', include_reads: 'true' }),
  );
  step('108-page-100000-is-the-largest-page-number', list({ page: '100000' }));

  // The list's refusals: the query's own checks, then the service's.
  step('110-page-0-is-refused', list({ page: '0' }));
  step('111-limit-101-is-refused', list({ limit: '101' }));
  step('112-a-page-that-is-not-a-number-is-refused', list({ page: 'two' }));
  step('113-a-fractional-limit-is-refused', list({ limit: '1.5' }));
  step('114-page-100001-is-refused', list({ page: '100001' }));
  step('115-a-from-that-is-not-a-date-is-refused', list({ from: 'yesterday' }));
  step(
    '116-a-week-date-javascript-cannot-read-is-refused-by-the-service',
    list({ from: '2026-W45' }),
  );
  step(
    '117-an-ordinal-date-javascript-cannot-read-is-refused-by-the-service',
    list({ to: '2026-306' }),
  );
  step(
    '118-from-after-to-is-refused',
    list({
      from: seededAt(700, 1).toISOString(),
      to: seededAt(700).toISOString(),
    }),
  );
  step(
    '119-a-201-character-actor-id-is-refused',
    list({ actor_id: 'a'.repeat(201) }),
  );
  step(
    '120-a-101-character-search-is-refused',
    list({ search: 's'.repeat(101) }),
  );
  step('121-an-unknown-query-key-is-refused', list({ market: 'TH' }));

  // The list's filters, each against the whole world.
  step('130-actor-id-lists-that-admins-rows', list({ actor_id: A2 }));
  step(
    '131-an-unknown-actor-id-below-every-stored-one-finds-nothing',
    list({ actor_id: A0 }),
  );
  step('132-a-blank-actor-id-is-no-filter', list({ actor_id: '   ' }));
  step('133-actor-id-is-trimmed', list({ actor_id: ` ${A2} ` }));
  step('134-action-lists-that-action', list({ action: 'brand.updated' }));
  step(
    '135-a-read-action-lists-its-reads-without-include-reads',
    list({ action: 'activity.exported' }),
  );
  step('136-entity-type-lists-that-type', list({ entity_type: 'brand' }));
  step(
    '137-entity-id-matches-the-row-or-a-subject-and-includes-reads',
    list({ entity_id: E2 }),
  );
  step(
    '138-an-unknown-entity-id-below-every-stored-one-finds-nothing',
    list({ entity_id: E0 }),
  );
  step(
    '139-brand-id-matches-the-brand-its-programmes-and-subjects-and-drops-entity-type',
    list({ brand_id: B2, entity_type: 'offer' }),
  );
  step(
    '140-an-unknown-brand-id-below-every-stored-one-finds-nothing',
    list({ brand_id: B0 }),
  );
  step(
    '141-brand-id-wins-over-entity-id',
    list({ brand_id: B2, entity_id: E2 }),
  );
  step(
    '142-search-matches-summary-label-or-action-as-literal-text-in-any-case',
    list({ search: NEEDLE }),
  );
  step('143-search-is-trimmed', list({ search: `  ${NEEDLE.toLowerCase()} ` }));
  step(
    '144-search-with-entity-id-must-match-both',
    list({ entity_id: E2, search: NEEDLE }),
  );
  step(
    '145-from-and-to-include-both-ends',
    list({
      from: seededAt(600).toISOString(),
      to: seededAt(700).toISOString(),
    }),
  );
  step(
    '146-from-alone-is-a-lower-bound',
    list({ from: seededAt(700).toISOString() }),
  );
  step(
    '147-to-alone-is-an-upper-bound',
    list({ to: seededAt(600).toISOString() }),
  );
  step(
    '148-from-equal-to-to-lists-that-instant',
    list({
      from: seededAt(650).toISOString(),
      to: seededAt(650).toISOString(),
    }),
  );
  step(
    '149-a-from-with-an-offset-is-read-in-its-own-zone',
    list({ from: '2026-11-01T20:00:00.000+05:00', include_reads: 'true' }),
  );
  step(
    '150-every-filter-at-once-for-a-country-team',
    list({
      actor_id: A2,
      action: 'offer.updated',
      entity_type: 'offer',
      search: 'SYNTHETIC.needle',
      from: seededAt(940).toISOString(),
      to: seededAt(1060).toISOString(),
    }),
    { world: combinedWorld, as: THAILAND },
  );
  step(
    '151-every-filter-with-a-subject-must-match-both-or-clauses',
    list({
      actor_id: A2,
      action: 'offer.updated',
      entity_type: 'offer',
      entity_id: E2,
      search: 'synthetic.needle',
      from: seededAt(940).toISOString(),
      to: seededAt(1060).toISOString(),
    }),
    { world: combinedWorld, as: THAILAND },
  );

  // Who may read, and in which markets.
  step(
    '160-a-country-team-lists-only-its-market',
    list({ include_reads: 'true' }),
    { as: THAILAND },
  );
  step('161-a-two-country-team-lists-either-market', list(), {
    as: THAILAND_AND_VIETNAM,
  });
  step('162-a-region-lists-its-countries', list(), { as: SOUTHEAST_ASIA });
  step('163-an-empty-country-assignment-lists-nothing', list(), {
    as: NO_COUNTRY,
  });
  step(
    '164-a-caller-with-no-role-reads-the-list-as-a-viewer',
    list({ limit: '3' }),
    {
      as: { role: undefined },
    },
  );
  step('165-a-viewer-reads-the-list', list({ limit: '3' }), { as: VIEWER });

  // The WebMCP budget: 22 agent reads of the list a minute per admin.
  step(
    '170-the-22nd-agent-read-in-a-minute-is-answered',
    { ...list({ limit: '1' }), headers: AGENT },
    { around: after(21, { ...list({ limit: '1' }), headers: AGENT }) },
  );
  step(
    '171-the-23rd-agent-read-in-a-minute-is-refused',
    { ...list({ limit: '1' }), headers: AGENT },
    { around: after(22, { ...list({ limit: '1' }), headers: AGENT }) },
  );
  step(
    '172-a-page-read-after-22-agent-reads-is-not-budgeted',
    list({ limit: '1' }),
    { around: after(22, { ...list({ limit: '1' }), headers: AGENT }) },
  );
  step(
    '173-an-mcp-session-is-budgeted-without-the-header',
    list({ limit: '1' }),
    {
      as: { session_channel: 'mcp' },
      around: after(22, list({ limit: '1' })),
    },
  );

  // The list's store failures.
  step('180-the-list-read-failing-answers-500', list(), {
    around: failOn(AdminActivityEvent, 'find'),
  });
  step('181-the-list-count-failing-answers-500', list(), {
    around: failOn(AdminActivityEvent, 'countDocuments'),
  });

  // The export.
  step('200-support-exports-every-matching-row-as-csv', exported(), {
    as: SUPPORT,
  });
  step('201-a-viewer-cannot-export', exported(), { as: VIEWER });
  step(
    '202-an-export-with-reads-fills-the-access-and-agent-columns',
    exported({ include_reads: 'true' }),
  );
  step(
    '203-an-export-of-one-entity-logs-it-as-the-subject',
    exported({ entity_id: E2 }),
  );
  step(
    '204-an-entity-id-in-capitals-is-logged-as-sent',
    exported({ entity_id: E2.toUpperCase() }),
  );
  step(
    '205-an-entity-id-that-is-not-24-hex-logs-no-subject',
    exported({ entity_id: 'synthetic-entity' }),
  );
  step(
    '206-a-padded-entity-id-is-trimmed-in-the-read-and-the-log',
    exported({ entity_id: ` ${E2} ` }),
  );
  step(
    '207-a-text-search-is-logged-by-kind-and-length',
    exported({ search: NEEDLE }),
  );
  step(
    '208-an-email-search-is-logged-by-kind-and-length',
    exported({ search: 'synthetic.needle@example.invalid' }),
  );
  step(
    '209-an-id-search-is-logged-by-kind-and-length',
    exported({ search: E2 }),
  );
  step(
    '210-a-phone-search-is-logged-by-kind-and-length',
    exported({ search: '0800000000' }),
  );
  step(
    '211-a-country-team-exports-only-its-market',
    exported({ include_reads: 'true' }),
    {
      as: THAILAND,
    },
  );
  step(
    '212-every-filter-at-once-in-an-export',
    exported({
      actor_id: A2,
      action: 'offer.updated',
      entity_type: 'offer',
      search: 'SYNTHETIC.needle',
      from: seededAt(940).toISOString(),
      to: seededAt(1060).toISOString(),
    }),
    { world: combinedWorld, as: THAILAND },
  );
  step(
    '213-an-export-of-nothing-sends-the-header-alone',
    exported({ actor_id: A0 }),
  );
  step('214-an-export-with-a-page-is-refused', exported({ page: '1' }));
  step(
    '215-an-export-from-after-to-is-refused-before-any-read',
    exported({
      from: seededAt(700, 1).toISOString(),
      to: seededAt(700).toISOString(),
    }),
  );
  step(
    '216-an-export-while-writes-are-frozen-logs-the-read-instead-of-storing-it',
    exported(),
    {
      around: withEnv({ MAINTENANCE_WRITES_FROZEN_ENABLED: '1' }),
    },
  );
  step('217-a-caller-with-no-subject-cannot-export', exported(), {
    as: { sub: '', username: '' },
  });
  step(
    '218-the-10th-export-in-a-minute-is-answered',
    exported({ actor_id: A0 }),
    {
      around: after(9, exported({ actor_id: A0 })),
    },
  );
  step(
    '219-the-11th-export-in-a-minute-is-refused',
    exported({ actor_id: A0 }),
    {
      around: after(10, exported({ actor_id: A0 })),
    },
  );

  // The export's cap and its store failures.
  step(
    '220-more-than-10000-matching-rows-refuse-the-export-before-the-read',
    exported(),
    {
      world: () => manyRows(10_001),
    },
  );
  step(
    '221-a-row-stored-between-the-count-and-the-read-refuses-the-export',
    exported(),
    {
      world: () => manyRows(10_000),
      around: storedBefore('find', () => manyRows(1, 20_000)),
    },
  );
  step('222-the-export-count-failing-answers-500', exported(), {
    around: failOn(AdminActivityEvent, 'countDocuments'),
  });
  step('223-the-export-read-failing-answers-500', exported(), {
    around: failOn(AdminActivityEvent, 'find'),
  });
  step('224-a-refused-access-log-write-sends-no-file', exported(), {
    around: refusing({ action: { $ne: 'activity.exported' } }),
  });
  step(
    '225-an-entity-id-holding-24-hex-in-a-longer-text-logs-no-subject',
    exported({ entity_id: `${E2}f` }),
  );
});
