import mongoose, { type Connection, type Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { MediaModule } from 'src/media/media.module';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { BrandGrouping } from './brand-grouping.schema';
import { BrandGroupingModule } from './brand-grouping.module';
import {
  READY_STATE,
  RECORDED_ENV,
  SEEDED_AT,
  StoredMediaStandInModule,
  brandId,
  brandRow,
  groupingId,
  mediaUrl,
  offerId,
  offerRow,
  replaceRows,
  routeRow,
} from './testing/brand-recording-rows';
import {
  RECORDING_ADMIN,
  commandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from './testing/recorded-effects';
import {
  afterCall,
  asCaller,
  atTheSeam,
  failCalls,
  failing,
  rejectCalls,
  setStepClock,
  type Around,
} from './testing/recording-kit';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';

/**
 * #6402 Part 35: what the four `admin/brand-grouping` routes answer, recorded
 * on today's code before any call moves behind the data-access layer:
 * `GET /admin/brand-grouping`, `POST /admin/brand-grouping/preview`,
 * `POST /admin/brand-grouping` (apply) and `POST /admin/brand-grouping/:id/undo`.
 * The real `BrandGroupingModule` boots on a real MongoDB replica set
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI)
 * with a frozen clock. Only `AuthAdminGuard` is replaced, so the real
 * `RolesGuard` runs and the role gate is recorded. `MediaModule` is a stand-in
 * (the category integrity module imports it; no route stores an image).
 *
 * KEPT, per step: the request; the status, headers and body (byte for byte);
 * the driver commands on `offers`, `brands`, `brand_routes` and
 * `brand_groupings` as the driver sent them, each with its transaction, and
 * every commit and abort; every row change in those collections (read through
 * a second connection that does not monitor commands); the new rows in
 * `admin_activity_events`; and every log line. The policy module's own
 * collections are NOT recorded: #6462 moves that code and records it.
 *
 * Worlds: the integrity switch reads the row `{ key: 'category-integrity' }`
 * of `policy_integrity_states`. The steps run in this order, and every step
 * seeds the row it needs, so a step is what its name says whatever ran before:
 * (1) NO ROW: the legacy world, writes with no session and a put-back list;
 * (2) A READY ROW at version 2: the enforced world, one transaction;
 * (3) A ROW THAT IS NOT READY: every write answers 503.
 * Reads (list, preview) do not read the row.
 *
 * Seeds: every collection a step may change is emptied and filled again
 * before the step. Ids are fixed (`35...`), `Types.ObjectId` is pinned so a
 * brand grouping creates has the same id on every run, and the clock is
 * 12:00 on 15 Nov 2026 in Bangkok plus the step's own number in minutes.
 * `plan_hash` and
 * `payload_hash` are computed by the code from the synthetic rows and kept as
 * computed; a step that applies with a matching `plan_hash` takes it from a
 * preview made at run time.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/brand-grouping';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const hex = (id: Types.ObjectId) => id.toHexString();

const get = (query = ''): RecordedRequest => ({
  method: 'GET',
  path: `${ROUTE}${query}`,
});
const preview = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/preview`,
  body,
});
const apply = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: ROUTE,
  body,
});
const undo = (id: string): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/${id}/undo`,
});

const logoOf = (name: string) => mediaUrl(`${name}-logo.png`);
const coverOf = (name: string) => mediaUrl(`${name}-cover.png`);

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

/** A link of a brand (a partner programme row), live in Thailand. */
function link(n: number, row: Row = {}): Row {
  const out = offerRow(n, {
    source: 'accesstrade',
    offer_id: 9100 + n,
    offer_name: `Synthetic Link ${n}`,
    countries_iso: ['TH'],
    commission_store: 1.5 + (n % 4),
    cashback_allowed: true,
    ...row,
  });
  // A legacy row has no `source` at all: leaving the key out is not the same
  // as storing null.
  if (out.source === undefined) delete out.source;
  return out;
}

/**
 * The record kept of a stored image. These say `legacy-unverified`: no bucket,
 * no object key, no digest, only the address the specs point at.
 */
const asset = (url: string, name: string): Row => ({
  provider: 'legacy-unverified',
  ownership: 'legacy-unverified',
  url,
  original_name: name,
  content_type: 'image/png',
  uploaded_at: SEEDED_AT,
  width: 64,
  height: 64,
  size_bytes: 1024,
});

/** A row without the listed keys: a stored row can lack a field. */
const without = (row: Row, ...keys: string[]): Row => {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
};

/** A link whose logo and cover each have an image record. */
const imaged = (n: number): Row =>
  link(n, {
    logo: logoOf(`l${n}`),
    banner: coverOf(`l${n}`),
    logo_asset: asset(logoOf(`l${n}`), `l${n}-logo.png`),
    banner_asset: asset(coverOf(`l${n}`), `l${n}-cover.png`),
  });

const A = 1; // Synthetic Brand Alpha: the usual target, Thailand, no image
const B = 2; // Synthetic Brand Beta: holds the links that move, has its own logo
const G = 3; // Synthetic Brand Gamma: switched off
const D = 4; // Synthetic Brand Delta: worldwide
const S = 5; // Synthetic Brand Sigma: Singapore
const T = 6; // Synthetic Brand Taken: holds the slug a new name would take
const C = 7; // Synthetic Brand Created: a brand an earlier grouping made
const Z = 9; // Synthetic Brand Zeta: holds a decoy row no step reads

function offers(): Row[] {
  return [
    link(1, { logo: logoOf('l1'), banner: coverOf('l1') }),
    link(2, { logo: logoOf('l2') }),
    link(3),
    link(4, { disabled: true }),
    link(5, { is_global: true, countries_iso: ['INTERNATIONAL'] }),
    link(6, { extra_store: true }),
    link(7, { brand_id: brandId(B), logo: logoOf('l7') }),
    link(8, { brand_id: brandId(B) }),
    link(9, { brand_id: brandId(B) }),
    link(10, { brand_id: brandId(A) }),
    link(11, { countries_iso: ['SG'] }),
    link(12, { brand_id: brandId(S), countries_iso: ['SG'] }),
    // One Involve campaign stored twice: the synced row and a legacy row with
    // no source. The legacy row is in Beta.
    link(13, { source: 'involve', offer_id: 8001 }),
    link(14, { source: undefined, offer_id: 8001, brand_id: brandId(B) }),
    // The same, with neither row in a brand.
    link(15, { source: 'involve', offer_id: 8002 }),
    link(16, { source: undefined, offer_id: 8002 }),
    link(17, {
      brand_id: brandId(D),
      is_global: true,
      countries_iso: ['INTERNATIONAL'],
    }),
    // The two links of the brand an earlier grouping created.
    link(18, { brand_id: brandId(C) }),
    link(19, { brand_id: brandId(C) }),
    // A Thailand-only link inside the worldwide brand.
    link(21, { brand_id: brandId(D) }),
    // Decoy: another partner's row with the campaign id of the Involve rows
    // 15 and 16 (8002), in a brand no step names. Only the `source` clause of
    // the duplicate read keeps it out of that read.
    link(70, { source: 'accesstrade', offer_id: 8002, brand_id: brandId(Z) }),
  ];
}

function brands(): Row[] {
  return [
    brandRow(A, 'Synthetic Brand Alpha'),
    brandRow(B, 'Synthetic Brand Beta', { logo: logoOf('beta') }),
    brandRow(G, 'Synthetic Brand Gamma', {
      disabled: true,
      switched_off: {
        reason: 'Paused for a synthetic review',
        by_id: 'seed-admin',
        by: 'seed-admin@example.invalid',
        at: SEEDED_AT,
        offer_ids: [],
      },
    }),
    brandRow(D, 'Synthetic Brand Delta', { is_global: true }),
    brandRow(S, 'Synthetic Brand Sigma', { default_country: 'SG' }),
    brandRow(T, 'Synthetic Brand Taken'),
    brandRow(C, 'Synthetic Brand Created'),
    brandRow(Z, 'Synthetic Brand Zeta'),
  ];
}

/**
 * Beta routes customers to link 9: a route of its brand blocks moving it.
 * Decoy: Alpha has a route to link 7, the link that moves out of Beta; only
 * the `brand_id` clause of the route read keeps it out.
 */
function routes(): Row[] {
  return [routeRow(1, B, 9, 'TH'), routeRow(9, A, 7, 'TH')];
}

type Grouping = {
  n: number;
  brand: number;
  created: boolean;
  links: Array<{ offer: number; before: number | null }>;
  before: Row | null;
  after: Row;
  status?: 'applied' | 'undone';
  country?: string;
  at?: string;
};

/** A saved grouping, as Apply writes it. `payload_hash` is a plain word. */
function grouping(g: Grouping): Row {
  const applied = new Date(g.at ?? '2026-11-10T05:00:00.000Z');
  return {
    _id: groupingId(g.n),
    request_id: `fake-grouping-${String(g.n).padStart(4, '0')}`,
    payload_hash: 'seeded-without-a-digest',
    country: g.country ?? 'TH',
    brand_id: brandId(g.brand),
    brand_created: g.created,
    links: g.links.map((l) => ({
      offer_id: offerId(l.offer),
      before_brand_id: l.before === null ? null : brandId(l.before),
    })),
    brand_before: g.before,
    brand_after: g.after,
    status: g.status ?? 'applied',
    applied_by: { id: 'seed-admin', label: 'seed-admin@example.invalid' },
    applied_at: applied,
    ...(g.status === 'undone'
      ? {
          undone_by: { id: 'seed-admin', label: 'seed-admin@example.invalid' },
          undone_at: new Date('2026-11-12T05:00:00.000Z'),
          undo_result: {
            reverted: [],
            skipped: [],
            source_deleted: [],
            brand_removed: false,
            media_restored: false,
            notes: [],
          },
        }
      : {}),
    createdAt: applied,
    updatedAt: applied,
  };
}

const snapshot = (name: string, row: Row = {}): Row => ({
  brand_name: name,
  brand_slug: name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, ''),
  logo: null,
  logo_asset: null,
  banner: null,
  banner_asset: null,
  ...row,
});

/** Three groupings for the list: two in Thailand, one in Singapore. */
const LISTED: Row[] = [
  grouping({
    n: 1,
    brand: C,
    created: true,
    links: [
      { offer: 18, before: null },
      { offer: 19, before: null },
    ],
    before: null,
    after: snapshot('Synthetic Brand Created'),
    at: '2026-11-10T05:00:00.000Z',
  }),
  grouping({
    n: 2,
    brand: A,
    created: false,
    links: [{ offer: 10, before: null }],
    before: snapshot('Synthetic Brand Alpha'),
    after: snapshot('Synthetic Brand Alpha'),
    status: 'undone',
    at: '2026-11-09T05:00:00.000Z',
  }),
  grouping({
    n: 3,
    brand: S,
    created: false,
    links: [{ offer: 12, before: null }],
    before: snapshot('Synthetic Brand Sigma'),
    after: snapshot('Synthetic Brand Sigma'),
    country: 'SG',
    at: '2026-11-11T05:00:00.000Z',
  }),
  grouping({
    n: 4,
    brand: B,
    created: false,
    links: [{ offer: 8, before: null }],
    before: snapshot('Synthetic Brand Beta', { logo: logoOf('beta') }),
    after: snapshot('Synthetic Brand Beta', { logo: logoOf('beta') }),
    at: '2026-11-12T05:00:00.000Z',
  }),
];

/**
 * Decoys every write step also seeds, and no write may read or change: a
 * grouping with another request id (the replay read), one whose links left
 * Beta and one, undone, whose links left Created (the two clauses of the
 * count that keeps a created brand).
 */
const WRITE_DECOYS: Row[] = [
  grouping({
    n: 20,
    brand: A,
    created: false,
    links: [{ offer: 10, before: B }],
    before: snapshot('Synthetic Brand Alpha'),
    after: snapshot('Synthetic Brand Alpha'),
  }),
  grouping({
    n: 21,
    brand: A,
    created: false,
    links: [{ offer: 10, before: C }],
    before: snapshot('Synthetic Brand Alpha'),
    after: snapshot('Synthetic Brand Alpha'),
    status: 'undone',
  }),
];

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };

describeLocalMongo(
  'admin brand grouping, recorded responses (#6402 Part 35)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(Offer.name),
      collectionOf(Brand.name),
      collectionOf(BrandRoute.name),
      collectionOf(BrandGrouping.name),
    ];

    const { replay, connection, server } = useAdminSlice(
      'admin-brand-grouping',
      baseMongoUri!,
      {
        module: withAdminGuardAccounts(BrandGroupingModule),
        guards: [AuthAdminGuard],
        user: caller,
        standIns: [[MediaModule, StoredMediaStandInModule]],
        env: RECORDED_ENV,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(sideConnection, collections),
          logs: everyLogEffect(),
        },
      },
    );

    /** The row the integrity switch reads: none, ready, or not ready. */
    type SwitchState = 'none' | 'ready' | 'applying';

    /** The seeds, plus rows a step adds or replaces. Run before the step. */
    async function world(
      more: {
        offers?: Row[];
        brands?: Row[];
        routes?: Row[];
        groupings?: Row[];
      } = {},
      name = '',
      state: SwitchState = 'none',
    ): Promise<void> {
      const byId = (base: Row[], extra: Row[] = []) => {
        const ids = new Set(extra.map((row) => String(row._id)));
        return [...base.filter((row) => !ids.has(String(row._id))), ...extra];
      };
      await replaceRows(
        side,
        collectionOf(Offer.name),
        byId(offers(), more.offers),
      );
      await replaceRows(
        side,
        collectionOf(Brand.name),
        byId(brands(), more.brands),
      );
      await replaceRows(
        side,
        collectionOf(BrandRoute.name),
        byId(routes(), more.routes),
      );
      await replaceRows(
        side,
        collectionOf(BrandGrouping.name),
        more.groupings ?? [],
      );
      // The switch's row is seeded for every step, so a step's world is what
      // its name says whatever ran before it.
      await replaceRows(
        side,
        collectionOf(PolicyIntegrityState.name),
        state === 'none'
          ? []
          : [
              state === 'ready'
                ? READY_STATE
                : { ...READY_STATE, status: state },
            ],
      );
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      // The integrity schemas ship with `autoIndex: false`: without their
      // indexes a write answers 503 once the switch is on.
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    /** One recorded step from fresh seeds. */
    async function step(
      name: string,
      req: RecordedRequest,
      more: Parameters<typeof world>[0] = {},
      as: Row = {},
    ): Promise<void> {
      await world(more, name);
      await asCaller(caller, as, () => replay(name, req));
    }

    // -------------------------------------------------------------------------
    // (1) NO ROW in policy_integrity_states: the legacy world. Reads first.
    // -------------------------------------------------------------------------

    describe('gates', () => {
      it('01-viewer-is-refused-on-a-superadmin-route', () =>
        step(
          '01-viewer-is-refused-on-a-superadmin-route',
          get(),
          {},
          {
            role: 'viewer',
          },
        ));
      it('02-support-role-is-refused-on-a-superadmin-route', () =>
        step(
          '02-support-role-is-refused-on-a-superadmin-route',
          get(),
          {},
          {
            role: 'support',
          },
        ));
      it('03-custom-role-with-the-catalogue-permission-is-still-refused', () =>
        step(
          '03-custom-role-with-the-catalogue-permission-is-still-refused',
          get(),
          {},
          { role: 'custom-role-recorded', permissions: ['brands:manage'] },
        ));
    });

    describe('list', () => {
      const lists: Array<[string, string]> = [
        ['10-list-with-no-groupings-is-empty', ''],
      ];
      it.each(lists)('%s', (name, query) => step(name, get(query)));

      const seeded: Array<[string, string]> = [
        ['11-list-newest-first-with-the-default-limit', ''],
        ['12-list-limit-1-keeps-the-newest', '?limit=1'],
        ['13-list-limit-50-is-allowed', '?limit=50'],
        ['14-list-limit-0-is-refused', '?limit=0'],
        ['15-list-limit-51-is-refused', '?limit=51'],
        ['16-list-limit-as-text-is-refused', '?limit=many'],
        ['17-list-one-country-leaves-out-the-others', '?country=TH'],
        ['18-list-other-country-reads-its-own', '?country=SG'],
        ['19-list-country-spelled-out-reads-as-its-code', '?country=Thailand'],
        ['20-list-with-no-market-is-refused', '?country=GLOBAL'],
        ['21-list-country-of-digits-is-refused', '?country=12'],
        [
          '22-list-country-over-40-characters-is-refused',
          `?country=${'x'.repeat(41)}`,
        ],
      ];
      it.each(seeded)('%s', (name, query) =>
        step(name, get(query), { groupings: LISTED }),
      );

      it('23-country-team-lists-only-its-own-markets', () =>
        step(
          '23-country-team-lists-only-its-own-markets',
          get(),
          {
            groupings: LISTED,
          },
          THAILAND,
        ));
      it('24-country-team-lists-its-market-by-name', () =>
        step(
          '24-country-team-lists-its-market-by-name',
          get('?country=TH'),
          {
            groupings: LISTED,
          },
          THAILAND,
        ));
      it('25-country-team-is-refused-another-market', () =>
        step(
          '25-country-team-is-refused-another-market',
          get('?country=SG'),
          {
            groupings: LISTED,
          },
          THAILAND,
        ));
      it('26-country-assignment-with-no-country-lists-nothing', () =>
        step(
          '26-country-assignment-with-no-country-lists-nothing',
          get(),
          {
            groupings: LISTED,
          },
          { scope: { kind: 'country', countryCodes: [] } },
        ));
    });

    describe('preview', () => {
      const ids = (...ns: number[]) => ns.map((n) => hex(offerId(n)));
      const newBrand = (
        name: string,
        offerNumbers: number[],
        more: Row = {},
      ) => ({
        country: 'TH',
        brand_name: name,
        offer_ids: ids(...offerNumbers),
        ...more,
      });
      const intoBrand = (
        b: number,
        offerNumbers: number[],
        more: Row = {},
      ) => ({
        country: 'TH',
        brand_id: hex(brandId(b)),
        offer_ids: ids(...offerNumbers),
        ...more,
      });

      const steps: Array<[string, Row]> = [
        [
          '30-new-brand-from-two-links-takes-the-first-logo-and-cover',
          newBrand('Synthetic Brand New', [1, 2]),
        ],
        [
          '31-new-brand-with-a-logo-and-a-cover-picked',
          newBrand('Synthetic Brand New', [1, 2], {
            logo_offer_id: hex(offerId(2)),
            cover_offer_id: hex(offerId(1)),
          }),
        ],
        [
          '32-existing-brand-takes-the-logo-of-a-chosen-link',
          intoBrand(A, [1, 3]),
        ],
        ['33-existing-brand-with-its-own-logo-keeps-it', intoBrand(B, [1, 3])],
        [
          '34-links-already-in-the-brand-leave-nothing-to-group',
          intoBrand(A, [10]),
        ],
        [
          '35-link-of-another-country-is-a-blocker',
          newBrand('Synthetic Brand New', [3, 11]),
        ],
        [
          '36-link-that-is-not-live-warns',
          newBrand('Synthetic Brand New', [3, 4]),
        ],
        [
          '37-worldwide-link-warns-of-every-market-tab',
          newBrand('Synthetic Brand New', [3, 5]),
        ],
        [
          '38-top-brands-link-warns-of-the-new-name',
          newBrand('Synthetic Brand New', [3, 6]),
        ],
        [
          '39-link-in-another-brand-moves-and-the-preview-says-what-it-leaves',
          intoBrand(A, [7]),
        ],
        ['40-link-a-brand-route-points-at-cannot-move', intoBrand(A, [9])],
        [
          '41-link-whose-duplicate-row-is-in-another-brand-cannot-move',
          intoBrand(A, [13]),
        ],
        [
          '42-link-whose-duplicate-row-is-in-no-brand-groups',
          newBrand('Synthetic Brand New', [15, 3]),
        ],
        [
          '43-unknown-link-is-a-blocker',
          newBrand('Synthetic Brand New', [3], {
            offer_ids: [hex(offerId(3)), hex(offerId(99))],
          }),
        ],
        [
          '44-new-name-whose-slug-is-taken-says-to-join-that-brand',
          newBrand('Synthetic Brand Taken', [3, 2]),
        ],
        [
          '45-new-name-with-no-letter-or-number-is-a-blocker',
          newBrand('!!!', [3, 2]),
        ],
        [
          '46-existing-brand-that-is-switched-off-is-a-blocker',
          intoBrand(G, [3]),
        ],
        [
          '47-one-link-cannot-make-a-brand',
          newBrand('Synthetic Brand New', [3]),
        ],
        [
          '48-logo-from-a-link-that-is-not-chosen-is-a-blocker',
          newBrand('Synthetic Brand New', [1, 2], {
            logo_offer_id: hex(offerId(3)),
          }),
        ],
        [
          '49-logo-from-a-link-with-no-logo-is-a-blocker',
          newBrand('Synthetic Brand New', [1, 3], {
            logo_offer_id: hex(offerId(3)),
          }),
        ],
        [
          '50-cover-from-a-link-with-no-cover-is-a-blocker',
          newBrand('Synthetic Brand New', [1, 2], {
            cover_offer_id: hex(offerId(2)),
          }),
        ],
        [
          '51-country-spelled-out-reads-as-its-code',
          newBrand('Synthetic Brand New', [1, 2], { country: 'Thailand' }),
        ],
      ];
      it.each(steps)('%s', (name, body) => step(name, preview(body)));

      const refused: Array<[string, Row]> = [
        [
          '60-no-brand-and-no-name-is-refused',
          { country: 'TH', offer_ids: ids(1, 2) },
        ],
        [
          '61-both-a-brand-and-a-name-is-refused',
          {
            country: 'TH',
            offer_ids: ids(1, 2),
            brand_id: hex(brandId(A)),
            brand_name: 'Synthetic Brand New',
          },
        ],
        ['62-blank-name-and-no-brand-is-refused', newBrand('   ', [1, 2])],
        ['63-unknown-brand-is-not-found', intoBrand(99, [1, 2])],
        [
          '64-country-that-is-not-a-market-is-refused',
          newBrand('Synthetic Brand New', [1, 2], { country: 'GLOBAL' }),
        ],
        ['65-empty-link-list-is-refused', newBrand('Synthetic Brand New', [])],
        [
          '66-more-than-50-links-are-refused',
          newBrand('Synthetic Brand New', [], {
            offer_ids: Array.from({ length: 51 }, (_, i) =>
              hex(offerId(100 + i)),
            ),
          }),
        ],
        [
          '67-repeated-link-is-refused',
          newBrand('Synthetic Brand New', [1, 1]),
        ],
        [
          '68-link-id-that-is-not-an-id-is-refused',
          newBrand('Synthetic Brand New', [1], {
            offer_ids: [hex(offerId(1)), 'not-an-id'],
          }),
        ],
        [
          '69-name-over-80-characters-is-refused',
          newBrand('S'.repeat(81), [1, 2]),
        ],
        [
          '70-missing-country-is-refused',
          { brand_name: 'Synthetic Brand New', offer_ids: ids(1, 2) },
        ],
        [
          '71-unknown-key-is-refused',
          newBrand('Synthetic Brand New', [1, 2], { dry_run: true }),
        ],
        [
          '72-logo-pick-that-is-not-an-id-is-refused',
          newBrand('Synthetic Brand New', [1, 2], {
            logo_offer_id: 'not-an-id',
          }),
        ],
        [
          '73-brand-that-is-not-an-id-is-refused',
          { country: 'TH', brand_id: 'not-an-id', offer_ids: ids(1, 2) },
        ],
      ];
      it.each(refused)('%s', (name, body) => step(name, preview(body)));

      const team: Array<[string, Row]> = [
        [
          '80-country-team-previews-a-new-brand-in-its-market',
          newBrand('Synthetic Brand New', [1, 2]),
        ],
        [
          '81-country-team-previews-a-brand-of-its-market',
          intoBrand(A, [1, 3]),
        ],
        [
          '82-country-team-is-refused-another-market',
          newBrand('Synthetic Brand New', [11, 3], { country: 'SG' }),
        ],
        [
          '83-country-team-is-refused-a-worldwide-link',
          newBrand('Synthetic Brand New', [3, 5]),
        ],
        [
          '84-country-team-is-refused-a-link-outside-its-market',
          newBrand('Synthetic Brand New', [3, 11]),
        ],
        ['85-country-team-is-refused-a-worldwide-brand', intoBrand(D, [3])],
        [
          '86-country-team-is-refused-a-brand-of-another-market',
          intoBrand(S, [3]),
        ],
        [
          '87-country-team-is-refused-moving-a-link-out-of-a-worldwide-brand',
          intoBrand(A, [21]),
        ],
      ];
      it.each(team)('%s', (name, body) =>
        step(name, preview(body), {}, THAILAND),
      );

      it('88-region-team-previews-a-worldwide-link-and-brand', () =>
        step(
          '88-region-team-previews-a-worldwide-link-and-brand',
          preview(intoBrand(D, [3, 5])),
          {},
          {
            scope: { kind: 'region', regionIds: ['sea'] },
          },
        ));

      // What the preview tells the brands the links leave. Each row below is a
      // seed of its own step, so the base world stays as it is for the others.
      const leaving = (
        n: number,
        name: string,
        linkNumbers: number[],
        row: Row = {},
        links: Record<number, Row> = {},
      ): World => ({
        brands: [brandRow(n, name, row)],
        offers: linkNumbers.map((o) =>
          link(o, { brand_id: brandId(n), ...links[o] }),
        ),
      });
      const mainOf = (o: number) => [
        {
          country: 'TH',
          offer_id: offerId(o),
          set_by: 'seed-admin',
          set_at: new Date('2026-11-10T05:00:00.000Z'),
        },
      ];
      const without = (row: Row, key: string): Row => {
        const copy = { ...row };
        delete copy[key];
        return copy;
      };

      const consequences: Array<[string, Row, World]> = [
        [
          '74-source-brand-left-with-one-link-hands-it-the-main-link',
          intoBrand(A, [40]),
          leaving(20, 'Synthetic Brand Theta', [40, 41]),
        ],
        [
          '75-source-brand-left-with-no-link-is-kept',
          intoBrand(A, [42]),
          leaving(21, 'Synthetic Brand Iota', [42]),
        ],
        [
          '76-source-brand-that-is-deleted-warns-undo-will-not-put-links-back',
          intoBrand(A, [43]),
          leaving(22, 'Synthetic Brand Kappa', [43], { disabled: true }),
        ],
        [
          '77-source-brand-left-with-no-link-in-the-market-says-so',
          intoBrand(A, [44]),
          leaving(
            23,
            'Synthetic Brand Lambda',
            [44, 45],
            {},
            {
              45: { countries_iso: ['SG'] },
            },
          ),
        ],
        [
          '78-source-brand-that-loses-its-main-link-asks-for-a-pick',
          intoBrand(A, [46]),
          leaving(24, 'Synthetic Brand Mu', [46, 47, 48], {
            main_links: mainOf(46),
          }),
        ],
        [
          '79-source-brand-that-loses-its-main-link-has-no-live-link-left-there',
          intoBrand(A, [49]),
          leaving(
            25,
            'Synthetic Brand Nu',
            [49, 50],
            { main_links: mainOf(49) },
            { 50: { disabled: true } },
          ),
        ],
        [
          '89-link-of-a-brand-that-no-longer-exists-moves-with-nothing-else-changed',
          intoBrand(A, [51]),
          { offers: [link(51, { brand_id: brandId(99) })] },
        ],
        [
          '90-source-brand-with-no-name-is-called-another-brand',
          intoBrand(A, [52]),
          leaving(26, '', [52, 53], { brand_slug: 'synthetic_unnamed' }),
        ],
        [
          '91-route-of-another-brand-does-not-block-a-moving-link',
          intoBrand(A, [7, 40]),
          {
            ...leaving(20, 'Synthetic Brand Theta', [40, 41]),
            routes: [routeRow(5, 20, 7, 'TH')],
          },
        ],
      ];
      it.each(consequences)('%s', (name, body, more) =>
        step(name, preview(body), more),
      );

      const wording: Array<[string, Row, World]> = [
        [
          '92-new-name-whose-slug-belongs-to-a-brand-with-no-name-says-the-slug',
          newBrand('Synthetic Brand Plain', [3, 2]),
          {
            brands: [brandRow(27, '', { brand_slug: 'synthetic_brand_plain' })],
          },
        ],
        [
          '93-switched-off-brand-with-no-name-is-called-that-brand',
          intoBrand(28, [3]),
          {
            brands: [
              brandRow(28, '', { brand_slug: 'synthetic_off', disabled: true }),
            ],
          },
        ],
        [
          '94-brand-with-no-slug-shows-the-slug-of-its-name',
          intoBrand(29, [3]),
          {
            brands: [
              without(brandRow(29, 'Synthetic Brand Unslugged'), 'brand_slug'),
            ],
          },
        ],
        [
          '95-link-with-no-name-is-shown-by-its-id',
          newBrand('Synthetic Brand New', [54, 3]),
          { offers: [without(link(54), 'offer_name')] },
        ],
        [
          '96-link-with-a-display-name-is-shown-by-it-on-its-own-card',
          newBrand('Synthetic Brand New', [55, 3]),
          {
            offers: [link(55, { offer_name_display: 'Synthetic Display 55' })],
          },
        ],
      ];
      it.each(wording)('%s', (name, body, more) =>
        step(name, preview(body), more),
      );

      // A row whose `source` is stored as null (the key is there, not left
      // out as in the other legacy rows) is an Involve campaign row too: the
      // duplicate read and its blocker must take it. Only this row needs the
      // `null` arm of the Involve check (#6812 review, L3).
      it('97-link-with-a-null-source-whose-duplicate-row-is-in-another-brand-cannot-move', () =>
        step(
          '97-link-with-a-null-source-whose-duplicate-row-is-in-another-brand-cannot-move',
          preview(intoBrand(A, [72])),
          {
            offers: [
              link(72, { source: null, offer_id: 8003 }),
              link(73, {
                source: 'involve',
                offer_id: 8003,
                brand_id: brandId(B),
              }),
            ],
          },
        ));
    });

    // -----------------------------------------------------------------------
    // The write routes: apply and undo, once in each integrity world
    // -----------------------------------------------------------------------

    type World = Parameters<typeof world>[0];
    const idsOf = (...ns: number[]) => ns.map((n) => hex(offerId(n)));
    const NEW_NAME = 'Synthetic Brand New';
    const newBody = (offerNumbers: number[], more: Row = {}): Row => ({
      country: 'TH',
      brand_name: NEW_NAME,
      offer_ids: idsOf(...offerNumbers),
      request_id: 'fake-grouping-1001',
      ...more,
    });
    const intoBody = (
      b: number,
      offerNumbers: number[],
      more: Row = {},
    ): Row => ({
      country: 'TH',
      brand_id: hex(brandId(b)),
      offer_ids: idsOf(...offerNumbers),
      request_id: 'fake-grouping-1002',
      ...more,
    });
    const modelOf = (name: string) =>
      connection().model(name) as unknown as object;
    const gid = (n: number) => hex(groupingId(n));

    /** The body of a preview for an apply body: no request id, no plan hash. */
    function previewOf(body: Row): Row {
      const copy = { ...body };
      delete copy.request_id;
      delete copy.plan_hash;
      return copy;
    }

    /** What a preview says now, to take its `plan_hash` as an admin would. */
    async function planHashOf(body: Row): Promise<string> {
      const res = await request(server())
        .post(`${ROUTE}/preview`)
        .send(previewOf(body));
      return res.body.plan_hash as string;
    }

    /** An unrecorded apply: it makes the state a recorded step starts from. */
    async function firstApply(body: Row): Promise<void> {
      const res = await request(server()).post(ROUTE).send(body);
      expect(res.status).toBe(201);
    }

    /**
     * Runs `competitor` once, after the plan was read and before the write
     * unit starts: `withNormalWrite` is the unit's first call, so this is the
     * seam a real race lands in.
     */
    const atTheUnit = (
      competitor: () => Promise<unknown>,
      go: () => Promise<void>,
    ) =>
      atTheSeam(
        CategoryIntegrityService.prototype,
        'withNormalWrite',
        competitor,
        go,
      );

    /** The writes of a unit, each as the spy that makes it fail. */
    const writes = {
      brandCreate: () => failCalls(modelOf(Brand.name), 'create', [1]),
      brandUpdate: (nth: number) =>
        failCalls(modelOf(Brand.name), 'updateOne', [nth]),
      brandDelete: () => failCalls(modelOf(Brand.name), 'deleteOne', [1]),
      offerUpdate: (nth: number) =>
        failCalls(modelOf(Offer.name), 'updateOne', [nth]),
      groupingCreate: () =>
        failCalls(modelOf(BrandGrouping.name), 'create', [1]),
      groupingFinish: () =>
        failCalls(modelOf(BrandGrouping.name), 'findOneAndUpdate', [1]),
      activity: () =>
        failCalls(AdminActivityService.prototype, 'appendRequiredInTx', [1]),
      touchAttach: (nth: number) =>
        failCalls(
          PolicyMediaAssetRegistryService.prototype,
          'touchAttachInSession',
          [nth],
        ),
    };

    async function runStep(
      name: string,
      make: () => Promise<RecordedRequest> | RecordedRequest,
      opts: {
        more?: World;
        as?: Row;
        around?: Around;
        state?: SwitchState;
      } = {},
    ): Promise<void> {
      await world(
        {
          ...opts.more,
          groupings: [...WRITE_DECOYS, ...(opts.more?.groupings ?? [])],
        },
        name,
        opts.state ?? 'none',
      );
      await asCaller(caller, opts.as ?? {}, async () => {
        const req = await make();
        const go = () => replay(name, req);
        await (opts.around ? opts.around(go) : go());
      });
    }

    // The worlds a step seeds, besides the base one.
    const createdGrouping = (n = 11) =>
      grouping({
        n,
        brand: C,
        created: true,
        links: [
          { offer: 18, before: null },
          { offer: 19, before: null },
        ],
        before: null,
        after: snapshot('Synthetic Brand Created'),
      });
    const created = (more: World = {}): World => ({
      ...more,
      groupings: [createdGrouping(), ...(more.groupings ?? [])],
    });
    /** Link 7 moved from Beta into Alpha, and Alpha took its logo. */
    const movedIntoAlpha = (
      o: { alphaLogo?: string; betaDeleted?: boolean } = {},
    ): World => ({
      offers: [link(7, { brand_id: brandId(A), logo: logoOf('l7') })],
      brands: [
        brandRow(A, 'Synthetic Brand Alpha', {
          logo: o.alphaLogo ?? logoOf('l7'),
        }),
        ...(o.betaDeleted
          ? [
              brandRow(B, 'Synthetic Brand Beta', {
                logo: logoOf('beta'),
                disabled: true,
              }),
            ]
          : []),
      ],
      groupings: [
        grouping({
          n: 12,
          brand: A,
          created: false,
          links: [{ offer: 7, before: B }],
          before: snapshot('Synthetic Brand Alpha'),
          after: snapshot('Synthetic Brand Alpha', { logo: logoOf('l7') }),
        }),
      ],
    });

    /**
     * Link 7 moved from Beta into Alpha. `before` and `after` are the media
     * the grouping saw on Alpha; `alpha` is what Alpha holds now.
     */
    const movedWithMedia = (
      before: Row,
      after: Row,
      alpha: Row = {},
    ): World => ({
      offers: [link(7, { brand_id: brandId(A), logo: logoOf('l7') })],
      brands: [brandRow(A, 'Synthetic Brand Alpha', alpha)],
      groupings: [
        grouping({
          n: 12,
          brand: A,
          created: false,
          links: [{ offer: 7, before: B }],
          before,
          after,
        }),
      ],
    });
    /**
     * A grouping of `links`, each from `from`, into Alpha. The rows a team
     * undo reads are the ones the step seeds: a brand, a link or an old brand
     * the step leaves out is gone.
     */
    const movedByTeam = (
      o: {
        brand?: number;
        links?: Array<{ offer: number; before: number | null }>;
        offers?: Row[];
        brands?: Row[];
      } = {},
    ): World => ({
      offers: o.offers ?? [
        link(7, { brand_id: brandId(o.brand ?? A), logo: logoOf('l7') }),
      ],
      brands: o.brands ?? [],
      groupings: [
        grouping({
          n: 12,
          brand: o.brand ?? A,
          created: false,
          links: o.links ?? [{ offer: 7, before: B }],
          before: snapshot('Synthetic Brand Alpha'),
          after: snapshot('Synthetic Brand Alpha'),
        }),
      ],
    });

    function writeSteps(label: 'legacy' | 'enforced', base: number): void {
      const name = (k: number, what: string) =>
        `${String(base + k)}-${label}-${what}`;
      const it1 = (
        k: number,
        what: string,
        make: () => Promise<RecordedRequest> | RecordedRequest,
        opts: { more?: World; as?: Row; around?: Around } = {},
      ) => {
        const full = name(k, what);
        it(full, () =>
          runStep(full, make, {
            ...opts,
            state: label === 'enforced' ? 'ready' : 'none',
          }),
        );
      };
      const rows = (model: string) => side.collection(collectionOf(model));
      const seam =
        (competitor: () => Promise<unknown>): Around =>
        (go) =>
          atTheUnit(competitor, go);
      const inUnit =
        label === 'legacy'
          ? 'the-writes-before-it-are-put-back'
          : 'the-transaction-is-aborted';

      describe(`apply (${label})`, () => {
        it1(1, 'first-apply-groups-a-new-brand', () => apply(newBody([1, 2])));
        it1(
          2,
          'same-request-id-and-links-answers-the-first-result',
          async () => {
            await firstApply(newBody([1, 2]));
            return apply(newBody([1, 2]));
          },
        );
        it1(3, 'same-request-id-with-other-links-is-refused', async () => {
          await firstApply(newBody([1, 2]));
          return apply(newBody([3, 2]));
        });
        it1(4, 'existing-brand-takes-the-links-and-the-logo', () =>
          apply(intoBody(A, [1, 3])),
        );
        it1(5, 'moves-with-no-plan-hash-are-refused', () =>
          apply(intoBody(A, [7])),
        );
        it1(6, 'stale-plan-hash-is-refused', () =>
          apply(intoBody(A, [7], { plan_hash: '0'.repeat(64) })),
        );
        it1(7, 'move-with-the-matching-plan-hash-moves-the-link', async () => {
          const body = intoBody(A, [7, 3]);
          return apply({ ...body, plan_hash: await planHashOf(body) });
        });
        it1(8, 'new-brand-with-the-matching-plan-hash-groups', async () => {
          const body = newBody([1, 2]);
          return apply({ ...body, plan_hash: await planHashOf(body) });
        });
        it1(9, 'blocker-is-refused-with-its-words', () =>
          apply(newBody([3, 11])),
        );
        it1(10, 'involve-duplicate-row-is-held-in-the-same-unit', () =>
          apply(newBody([15, 3])),
        );
        it1(
          11,
          'country-team-groups-a-new-brand-in-its-market',
          () => apply(newBody([1, 2])),
          { as: THAILAND },
        );
        it1(
          12,
          'country-team-is-refused-another-market',
          () => apply(newBody([11, 3], { country: 'SG' })),
          { as: THAILAND },
        );
        it1(13, 'country-that-is-not-a-market-is-refused', () =>
          apply(newBody([1, 2], { country: 'GLOBAL' })),
        );
        it1(14, 'request-id-that-is-too-short-is-refused', () =>
          apply(newBody([1, 2], { request_id: 'short' })),
        );
        it1(15, 'plan-hash-that-is-not-hex-is-refused', () =>
          apply(newBody([1, 2], { plan_hash: 'not-a-hash' })),
        );
        it1(24, 'new-brand-with-a-logo-and-a-cover-picked', () =>
          apply(
            newBody([1, 2], {
              logo_offer_id: hex(offerId(2)),
              cover_offer_id: hex(offerId(1)),
            }),
          ),
        );
        it1(25, 'two-moved-links-are-counted-in-the-history-line', async () => {
          const body = intoBody(A, [7, 8]);
          return apply({ ...body, plan_hash: await planHashOf(body) });
        });
        it1(26, 'picked-logo-replaces-the-logo-the-brand-had', () =>
          apply(intoBody(B, [1, 2], { logo_offer_id: hex(offerId(2)) })),
        );
        it1(
          27,
          'new-brand-takes-the-image-records-with-the-logo-and-cover',
          () => apply(newBody([1, 2])),
          { more: { offers: [imaged(1)] } },
        );
        it1(28, 'existing-brand-with-its-own-logo-takes-only-a-cover', () =>
          apply(intoBody(B, [1, 3])),
        );
        it1(
          29,
          'new-brand-from-a-link-that-has-no-campaign-id',
          () => apply(newBody([71, 3])),
          {
            more: {
              offers: [without(link(71, { source: 'involve' }), 'offer_id')],
            },
          },
        );
        it1(
          30,
          'both-rows-of-one-campaign-are-not-held-against-each-other',
          () => apply(newBody([15, 16])),
        );
      });

      describe(`apply losing a race (${label})`, () => {
        it1(
          16,
          'route-added-meanwhile-refuses-the-move',
          async () => {
            const body = intoBody(A, [7]);
            return apply({ ...body, plan_hash: await planHashOf(body) });
          },
          {
            around: seam(() =>
              rows(BrandRoute.name).insertOne(routeRow(2, B, 7, 'TH')),
            ),
          },
        );
        it1(
          17,
          'link-changed-meanwhile-is-refused',
          () => apply(newBody([1, 2])),
          {
            around: seam(() =>
              rows(Offer.name).updateOne(
                { _id: offerId(1) },
                { $set: { brand_id: brandId(B) } },
              ),
            ),
          },
        );
        it1(
          18,
          'logo-changed-meanwhile-is-refused',
          () => apply(intoBody(A, [1, 3])),
          {
            around: seam(() =>
              rows(Brand.name).updateOne(
                { _id: brandId(A) },
                { $set: { logo: logoOf('someone-else') } },
              ),
            ),
          },
        );
        it1(
          19,
          'duplicate-row-put-in-another-brand-meanwhile-is-refused',
          () => apply(newBody([15, 3])),
          {
            around: seam(() =>
              rows(Offer.name).updateOne(
                { _id: offerId(16) },
                { $set: { brand_id: brandId(B) } },
              ),
            ),
          },
        );
        it1(
          20,
          'brand-switched-off-meanwhile-is-refused',
          () => apply(intoBody(A, [3])),
          {
            around: seam(() =>
              rows(Brand.name).updateOne(
                { _id: brandId(A) },
                { $set: { disabled: true } },
              ),
            ),
          },
        );
        it1(
          21,
          'brand-name-taken-meanwhile-is-refused',
          () => apply(newBody([1, 2])),
          {
            around: seam(() =>
              rows(Brand.name).insertOne(brandRow(8, NEW_NAME)),
            ),
          },
        );
        it1(
          22,
          'winner-with-the-same-request-answers-its-result',
          () => apply(newBody([1, 2])),
          {
            around: seam(() =>
              request(server())
                .post(ROUTE)
                .send(newBody([1, 2])),
            ),
          },
        );
        it1(
          23,
          'winner-with-other-links-refuses-the-request-id',
          () => apply(newBody([1, 2])),
          {
            around: seam(() =>
              request(server())
                .post(ROUTE)
                .send(newBody([3, 2])),
            ),
          },
        );
      });

      describe(`undo (${label})`, () => {
        it1(30, 'removes-the-brand-grouping-made', () => undo(gid(11)), {
          more: created(),
        });
        it1(31, 'puts-back-a-moved-link-and-the-logo', () => undo(gid(12)), {
          more: movedIntoAlpha(),
        });
        it1(
          32,
          'leaves-a-link-where-its-old-brand-was-deleted',
          () => undo(gid(12)),
          { more: movedIntoAlpha({ betaDeleted: true }) },
        );
        it1(33, 'skips-a-link-moved-since', () => undo(gid(11)), {
          more: created({ offers: [link(18, { brand_id: brandId(B) })] }),
        });
        it1(34, 'leaves-a-logo-changed-since', () => undo(gid(12)), {
          more: movedIntoAlpha({ alphaLogo: logoOf('someone-else') }),
        });
        it1(
          35,
          'keeps-a-brand-that-links-were-added-to-after',
          () => undo(gid(11)),
          { more: created({ offers: [link(20, { brand_id: brandId(C) })] }) },
        );
        it1(36, 'keeps-a-brand-that-has-a-route', () => undo(gid(11)), {
          more: created({ routes: [routeRow(2, C, 18, 'TH')] }),
        });
        it1(
          37,
          'keeps-a-brand-another-grouping-moved-links-out-of',
          () => undo(gid(11)),
          {
            more: created({
              groupings: [
                grouping({
                  n: 13,
                  brand: A,
                  created: false,
                  links: [{ offer: 7, before: C }],
                  before: snapshot('Synthetic Brand Alpha'),
                  after: snapshot('Synthetic Brand Alpha'),
                  at: '2026-11-11T05:00:00.000Z',
                }),
              ],
            }),
          },
        );
        it1(38, 'already-undone-answers-the-record', () => undo(gid(16)), {
          more: {
            groupings: [
              {
                ...createdGrouping(16),
                status: 'undone',
                undone_by: {
                  id: 'seed-admin',
                  label: 'seed-admin@example.invalid',
                },
                undone_at: new Date('2026-11-12T05:00:00.000Z'),
                undo_result: {
                  reverted: [],
                  skipped: [],
                  source_deleted: [],
                  brand_removed: true,
                  media_restored: false,
                  notes: [],
                },
              },
            ],
          },
        });
        it1(
          39,
          'refused-when-it-would-split-an-involve-campaign',
          () => undo(gid(14)),
          {
            more: {
              offers: [
                link(13, {
                  source: 'involve',
                  offer_id: 8001,
                  brand_id: brandId(A),
                }),
                link(14, {
                  source: undefined,
                  offer_id: 8001,
                  brand_id: brandId(T),
                }),
              ],
              groupings: [
                grouping({
                  n: 14,
                  brand: A,
                  created: false,
                  links: [{ offer: 13, before: B }],
                  before: snapshot('Synthetic Brand Alpha'),
                  after: snapshot('Synthetic Brand Alpha'),
                }),
              ],
            },
          },
        );
        it1(40, 'id-that-is-not-an-id-is-refused', () => undo('not-an-id'));
        it1(41, 'unknown-grouping-is-not-found', () => undo(gid(99)));
        it1(42, 'country-team-undoes-its-own-grouping', () => undo(gid(11)), {
          more: created(),
          as: THAILAND,
        });
        it1(
          43,
          'country-team-is-refused-another-markets-grouping',
          () => undo(gid(3)),
          { more: { groupings: [LISTED[2]] }, as: THAILAND },
        );
        it1(
          44,
          'country-team-is-refused-a-worldwide-brand',
          () => undo(gid(15)),
          {
            more: {
              groupings: [
                grouping({
                  n: 15,
                  brand: D,
                  created: false,
                  links: [{ offer: 21, before: null }],
                  before: snapshot('Synthetic Brand Delta'),
                  after: snapshot('Synthetic Brand Delta'),
                }),
              ],
            },
            as: THAILAND,
          },
        );
        it1(
          45,
          'country-team-is-refused-putting-a-link-back-into-a-worldwide-brand',
          () => undo(gid(17)),
          {
            more: {
              offers: [link(21, { brand_id: brandId(A) })],
              groupings: [
                grouping({
                  n: 17,
                  brand: A,
                  created: false,
                  links: [{ offer: 21, before: D }],
                  before: snapshot('Synthetic Brand Alpha'),
                  after: snapshot('Synthetic Brand Alpha'),
                }),
              ],
            },
            as: THAILAND,
          },
        );
        it1(
          46,
          'second-undo-racing-the-first-answers-the-finished-record',
          () => undo(gid(11)),
          {
            more: created(),
            around: seam(() =>
              request(server()).post(`${ROUTE}/${gid(11)}/undo`),
            ),
          },
        );
        it1(
          47,
          'link-added-between-the-brand-delete-and-the-recount',
          () => undo(gid(11)),
          {
            more: created(),
            around: async (go) => {
              const spy = afterCall(
                modelOf(Brand.name),
                'deleteOne',
                async () => {
                  await rows(Offer.name).insertOne(
                    link(30, { brand_id: brandId(C) }),
                  );
                },
              );
              try {
                await go();
              } finally {
                spy.mockRestore();
              }
            },
          },
        );

        // What Undo puts back of the media, and what it says of the brand.
        const imageOf = (name: string): Row => ({
          logo: logoOf(name),
          logo_asset: asset(logoOf(name), `${name}-logo.png`),
        });
        it1(
          48,
          'puts-back-the-logo-and-the-logo-record-the-brand-had',
          () => undo(gid(12)),
          {
            more: movedWithMedia(
              snapshot('Synthetic Brand Alpha', imageOf('old')),
              snapshot('Synthetic Brand Alpha', imageOf('l7')),
              imageOf('l7'),
            ),
          },
        );
        it1(
          49,
          'puts-back-a-moved-link-and-leaves-the-media-alone-when-none-changed',
          () => undo(gid(12)),
          {
            more: movedWithMedia(
              snapshot('Synthetic Brand Alpha'),
              snapshot('Synthetic Brand Alpha'),
            ),
          },
        );
        it1(
          50,
          'takes-away-the-cover-and-its-record-the-grouping-gave-the-brand',
          () => undo(gid(12)),
          {
            more: movedWithMedia(
              snapshot('Synthetic Brand Alpha'),
              snapshot('Synthetic Brand Alpha', {
                banner: coverOf('l1'),
                banner_asset: asset(coverOf('l1'), 'l1-cover.png'),
              }),
              {
                banner: coverOf('l1'),
                banner_asset: asset(coverOf('l1'), 'l1-cover.png'),
              },
            ),
          },
        );
        const betaDeleted = brandRow(B, 'Synthetic Brand Beta', {
          logo: logoOf('beta'),
          disabled: true,
        });
        const createdFrom = (...fromBeta: number[]): World => ({
          offers: [link(19)],
          brands: [betaDeleted],
          groupings: [
            grouping({
              n: 11,
              brand: C,
              created: true,
              links: fromBeta.map((offer) => ({ offer, before: B })),
              before: null,
              after: snapshot('Synthetic Brand Created'),
            }),
          ],
        });
        it1(51, 'keeps-a-brand-for-the-link-that-stayed', () => undo(gid(11)), {
          more: createdFrom(18),
        });
        it1(
          52,
          'keeps-a-brand-for-the-links-that-stayed',
          () => undo(gid(11)),
          { more: { ...createdFrom(18, 19), offers: [] } },
        );
        it1(
          53,
          'keeps-a-brand-that-several-links-were-added-to-after',
          () => undo(gid(11)),
          {
            more: created({
              offers: [
                link(20, { brand_id: brandId(C) }),
                link(22, { brand_id: brandId(C) }),
              ],
            }),
          },
        );
        it1(
          54,
          'country-team-undoes-a-grouping-whose-brand-was-removed',
          () => undo(gid(12)),
          { more: movedByTeam({ brand: 40 }), as: THAILAND },
        );
        it1(
          55,
          'country-team-undoes-a-grouping-whose-link-was-removed',
          () => undo(gid(12)),
          {
            more: movedByTeam({
              links: [
                { offer: 7, before: B },
                { offer: 90, before: B },
              ],
            }),
            as: THAILAND,
          },
        );
        it1(
          56,
          'country-team-undoes-a-grouping-whose-old-brand-was-removed',
          () => undo(gid(12)),
          {
            more: movedByTeam({ links: [{ offer: 7, before: 41 }] }),
            as: THAILAND,
          },
        );
        const splitTwoWays: World = {
          offers: [
            link(13, {
              source: 'involve',
              offer_id: 8001,
              brand_id: brandId(A),
            }),
            link(14, {
              source: undefined,
              offer_id: 8001,
              brand_id: brandId(T),
            }),
          ],
          groupings: [
            grouping({
              n: 14,
              brand: A,
              created: false,
              links: [{ offer: 13, before: B }],
              before: snapshot('Synthetic Brand Alpha'),
              after: snapshot('Synthetic Brand Alpha'),
            }),
          ],
        };
        // Three campaigns, each stored as its synced row and a legacy row (the
        // unique index on source and campaign id allows no more). The legacy
        // rows are inserted, and ordered by campaign id, as: in no brand, in
        // Beta (where the links are going back), in Taken.
        const threeCampaigns: World = {
          offers: [
            link(64, { source: undefined, offer_id: 8011 }),
            link(66, {
              source: undefined,
              offer_id: 8012,
              brand_id: brandId(B),
            }),
            link(68, {
              source: undefined,
              offer_id: 8013,
              brand_id: brandId(T),
            }),
            link(63, {
              source: 'involve',
              offer_id: 8011,
              brand_id: brandId(A),
            }),
            link(65, {
              source: 'involve',
              offer_id: 8012,
              brand_id: brandId(A),
            }),
            link(67, {
              source: 'involve',
              offer_id: 8013,
              brand_id: brandId(A),
            }),
          ],
          groupings: [
            grouping({
              n: 14,
              brand: A,
              created: false,
              links: [
                { offer: 63, before: B },
                { offer: 65, before: B },
                { offer: 67, before: B },
              ],
              before: snapshot('Synthetic Brand Alpha'),
              after: snapshot('Synthetic Brand Alpha'),
            }),
          ],
        };
        it1(
          57,
          'refused-naming-the-campaign-held-elsewhere-among-three-campaigns',
          () => undo(gid(14)),
          { more: threeCampaigns },
        );
        it1(
          59,
          'leaves-a-link-in-a-brand-with-no-name-when-its-old-brand-was-deleted',
          () => undo(gid(12)),
          {
            more: {
              offers: [link(7, { brand_id: brandId(A), logo: logoOf('l7') })],
              groupings: [
                grouping({
                  n: 12,
                  brand: A,
                  created: false,
                  links: [{ offer: 7, before: 41 }],
                  before: snapshot(''),
                  after: snapshot(''),
                }),
              ],
            },
          },
        );
        if (label === 'legacy') {
          // Only without a transaction can the other row move between the
          // write that held it and the read that names it.
          it1(
            58,
            'refused-without-naming-a-row-that-left-its-brand-meanwhile',
            () => undo(gid(14)),
            {
              more: splitTwoWays,
              around: async (go) => {
                const spy = afterCall(
                  modelOf(Offer.name),
                  'updateOne',
                  async () => {
                    await rows(Offer.name).updateOne(
                      { _id: offerId(14) },
                      { $unset: { brand_id: 1 } },
                    );
                  },
                  2,
                );
                try {
                  await go();
                } finally {
                  spy.mockRestore();
                }
              },
            },
          );
        }
      });

      describe(`every write failing alone (${label})`, () => {
        // A point may carry its own legacy ending: what its recording shows,
        // where the common one ("the writes before it are put back") is not it.
        type Point = [string, () => jest.SpyInstance, string?];
        const cases: Array<{
          key: string;
          world?: World;
          req: () => Promise<RecordedRequest> | RecordedRequest;
          points: Point[];
        }> = [
          {
            key: 'apply-a-new-brand',
            req: () => apply(newBody([1, 2])),
            points: [
              ['brand-create', writes.brandCreate],
              ...(label === 'enforced'
                ? ([
                    ['media-registry-touch', () => writes.touchAttach(1)],
                  ] as Point[])
                : []),
              ['first-link-write', () => writes.offerUpdate(1)],
              ['second-link-write', () => writes.offerUpdate(2)],
              ['grouping-record', writes.groupingCreate],
              ['activity-row', writes.activity],
            ],
          },
          {
            key: 'apply-an-existing-brand-with-a-move',
            req: async () => {
              const body = intoBody(A, [7, 3]);
              return apply({ ...body, plan_hash: await planHashOf(body) });
            },
            points: [
              ['brand-logo-write', () => writes.brandUpdate(1)],
              ...(label === 'enforced'
                ? ([
                    ['media-registry-touch', () => writes.touchAttach(1)],
                  ] as Point[])
                : []),
              ['moved-link-write', () => writes.offerUpdate(1)],
              ['second-link-write', () => writes.offerUpdate(2)],
              ['brand-touch', () => writes.brandUpdate(2)],
              ['grouping-record', writes.groupingCreate],
              ['activity-row', writes.activity],
            ],
          },
          {
            key: 'undo-a-created-brand',
            world: created(),
            req: () => undo(gid(11)),
            points: [
              ['first-link-write', () => writes.offerUpdate(1)],
              ['second-link-write', () => writes.offerUpdate(2)],
              ['brand-delete', writes.brandDelete],
              ['grouping-finish', writes.groupingFinish],
              ['activity-row', writes.activity],
            ],
          },
          {
            key: 'undo-an-existing-brand-with-a-move',
            world: movedIntoAlpha(),
            req: () => undo(gid(12)),
            points: [
              ['moved-link-write', () => writes.offerUpdate(1)],
              // Undo registers the put-back of a link write only after the
              // old brand was touched, so a failed touch leaves that link write
              // in place: the legacy recording shows no put-back (#6812 review).
              [
                'old-brand-touch',
                () => writes.brandUpdate(1),
                'the-link-write-before-it-is-not-put-back',
              ],
              ['logo-restore', () => writes.brandUpdate(2)],
              ['grouping-finish', writes.groupingFinish],
              ['activity-row', writes.activity],
            ],
          },
        ];
        let k = 60;
        for (const c of cases) {
          for (const [index, [what, spy, legacyEnding]] of c.points.entries()) {
            k += 1;
            // The first write of a unit has nothing before it to put back.
            const after =
              label === 'legacy' && index === 0
                ? 'nothing-was-written-before-it'
                : label === 'legacy' && legacyEnding
                  ? legacyEnding
                  : inUnit;
            it1(k, `${c.key}-${what}-fails-and-${after}`, c.req, {
              more: c.world,
              around: failing(spy),
            });
          }
        }
        if (label === 'legacy') {
          it1(
            k + 1,
            'apply-a-new-brand-second-link-write-fails-and-a-put-back-fails-too',
            () => apply(newBody([1, 2])),
            {
              around: failing(() =>
                failCalls(modelOf(Offer.name), 'updateOne', [2, 3]),
              ),
            },
          );
          it1(
            k + 2,
            'apply-a-new-brand-activity-row-fails-and-a-put-back-matches-nothing',
            () => apply(newBody([1, 2])),
            {
              around: failing(() =>
                failCalls(
                  AdminActivityService.prototype,
                  'appendRequiredInTx',
                  [1],
                  async () => {
                    await rows(Offer.name).updateOne(
                      { _id: offerId(1) },
                      { $set: { brand_id: brandId(B) } },
                    );
                  },
                ),
              ),
            },
          );
        }

        // The Involve duplicate hold is one more write of the unit. It runs
        // only for a link whose campaign is stored twice, so the cases above
        // (links with no other row) never reach it: it has its own seeds and
        // its own steps. It fails as a store's write does, with a rejected
        // promise: the cases above throw at the call, and a mutant that chains
        // `.catch()` on the hold's write is met only by a rejection (#6812).
        const movedWithItsOtherRow: World = {
          // Link 13 was grouped into Alpha from Beta. Its other row (link 14)
          // is in Beta, where link 13 goes back: nothing is in the way, so the
          // hold writes and the unit goes on.
          offers: [
            link(13, {
              source: 'involve',
              offer_id: 8001,
              brand_id: brandId(A),
            }),
          ],
          groupings: [
            grouping({
              n: 14,
              brand: A,
              created: false,
              links: [{ offer: 13, before: B }],
              before: snapshot('Synthetic Brand Alpha'),
              after: snapshot('Synthetic Brand Alpha'),
            }),
          ],
        };
        const holdCases: Array<{
          k: number;
          key: string;
          world?: World;
          req: () => Promise<RecordedRequest> | RecordedRequest;
          hold: number;
          legacyEnding: string;
        }> = [
          {
            // The brand is created and links 15 and 3 are written (link calls
            // 1 and 2); then link 15's other row (16) is held (link call 3).
            // Every write before it is put back.
            k: 84,
            key: 'apply-a-new-brand-with-an-involve-link',
            req: () => apply(newBody([15, 3])),
            hold: 3,
            legacyEnding: 'the-writes-before-it-are-put-back',
          },
          {
            // Link 13 goes back to Beta (link call 1) and Beta is touched; then
            // link 13's other row (14) is held (link call 2). The link write is
            // put back; the touch of Beta's `updatedAt` is not.
            k: 85,
            key: 'undo-an-existing-brand-with-an-involve-move',
            world: movedWithItsOtherRow,
            req: () => undo(gid(14)),
            hold: 2,
            legacyEnding: 'the-link-write-before-it-is-put-back',
          },
        ];
        for (const c of holdCases) {
          const after = label === 'legacy' ? c.legacyEnding : inUnit;
          it1(c.k, `${c.key}-duplicate-row-hold-fails-and-${after}`, c.req, {
            more: c.world,
            around: failing(() =>
              rejectCalls(modelOf(Offer.name), 'updateOne', [c.hold]),
            ),
          });
        }
      });
    }

    // (1) NO ROW in policy_integrity_states: the legacy world.
    writeSteps('legacy', 100);

    // (2) A READY ROW at version 2: the enforced world.
    writeSteps('enforced', 400);

    // (3) A ROW THAT IS NOT READY: every write answers 503. The row stays so.
    describe('the integrity switch is not ready', () => {
      it('700-not-ready-apply-answers-503', () =>
        runStep(
          '700-not-ready-apply-answers-503',
          () => apply(newBody([1, 2])),
          {
            state: 'applying',
          },
        ));
      it('701-not-ready-undo-answers-503', () =>
        runStep('701-not-ready-undo-answers-503', () => undo(gid(11)), {
          more: created(),
          state: 'applying',
        }));
      it('702-not-ready-preview-still-answers', () =>
        runStep(
          '702-not-ready-preview-still-answers',
          () => preview(previewOf(newBody([1, 2]))),
          { state: 'applying' },
        ));
    });
  },
);
