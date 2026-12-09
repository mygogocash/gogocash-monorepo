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
import { PolicyIntegrityState } from 'src/policy/schemas/policy-integrity-state.schema';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { type RecordedRequest } from 'src/test-support/recorded-response';

import { BrandGroupingModule } from './brand-grouping.module';
import { BrandJoin } from './brand-join.schema';
import {
  READY_STATE,
  RECORDED_ENV,
  SEEDED_AT,
  StoredMediaStandInModule,
  brandId,
  brandRow,
  joinId,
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
 * #6402 Part 35: what the two `admin/brand-join` routes answer, recorded on
 * today's code before any call moves behind the data-access layer:
 * `POST /admin/brand-join` and `POST /admin/brand-join/:id/undo`. They live in
 * the same module as brand grouping and share its write unit, so the real
 * `BrandGroupingModule` boots here as it does in `brand-grouping.recorded`
 * (its own app and its own recordings directory). Only `AuthAdminGuard` is
 * replaced; `MediaModule` is a stand-in.
 *
 * KEPT, per step: the request; the status, headers and body (byte for byte);
 * the driver commands on `offers`, `brands`, `brand_routes` and `brand_joins`
 * as the driver sent them, each with its transaction, and every commit and
 * abort; every row change in those collections (read through a second
 * connection that does not monitor commands); the new rows in
 * `admin_activity_events`; and every log line. The policy module's own
 * collections are NOT recorded: #6462 moves that code and records it.
 *
 * Worlds, in this order, each step seeding the row it needs:
 * (1) NO ROW in `policy_integrity_states`: the legacy world, writes with no
 *     session and a put-back list;
 * (2) A READY ROW at version 2: the enforced world, one transaction;
 * (3) A ROW THAT IS NOT READY: every write answers 503.
 * A refusal that is the same in both worlds (the body, the gate, a market the
 * admin is not in) is recorded once, in the legacy world.
 *
 * Seeds: every collection a step may change is emptied and filled again before
 * the step; ids are fixed (`35...`); `Types.ObjectId` is pinned; the clock is
 * 12:00 on 15 Nov 2026 in Bangkok plus the step's own number in minutes.
 * `payload_hash` is computed by the code from the synthetic picks and kept as
 * computed; a record a step seeds holds the plain word "seeded-without-a-digest".
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/brand-join';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const hex = (id: Types.ObjectId) => id.toHexString();

const join = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: ROUTE,
  body,
});
const undo = (id: string): RecordedRequest => ({
  method: 'POST',
  path: `${ROUTE}/${id}/undo`,
});

const A = 1; // Synthetic Brand Alpha: Thailand
const B = 2; // Synthetic Brand Beta: Thailand
const G = 3; // Synthetic Brand Gamma: switched off
const D = 4; // Synthetic Brand Delta: worldwide
const S = 5; // Synthetic Brand Sigma: Singapore
const X = 6; // Synthetic Brand Deleted: disabled, no switch-off record

/** A campaign row Find returned (a partner programme): in no brand. */
function campaign(n: number, row: Row = {}): Row {
  const out = offerRow(n, {
    source: 'involve',
    offer_id: 7100 + n,
    offer_name: `Synthetic Campaign ${n}`,
    status: 'approved',
    disabled: false,
    countries_iso: ['TH'],
    ...row,
  });
  // A legacy row has no `source` at all: leaving the key out is not the same
  // as storing null.
  if (out.source === undefined) delete out.source;
  return out;
}

/** A row without the listed keys: a stored row can lack a field. */
const without = (row: Row, ...keys: string[]): Row => {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
};

function offers(): Row[] {
  return [
    campaign(1),
    campaign(2, { countries_iso: ['TH', 'SG'] }),
    campaign(3, { source: 'accesstrade', offer_id: 7103 }),
    campaign(4, { source: 'optimise', offer_id: 7104 }),
    // One Involve campaign twice: the synced row has the lower id, the legacy
    // row with no source the higher one.
    campaign(5, { offer_id: 7105 }),
    campaign(6, { source: undefined, offer_id: 7105 }),
    // Held: already in a brand.
    campaign(7, { offer_id: 7107, brand_id: brandId(B) }),
    campaign(8, {
      offer_id: 7108,
      is_global: true,
      countries_iso: ['INTERNATIONAL'],
    }),
    campaign(9, { offer_id: 7109, countries_iso: ['SG'] }),
    // Members of the brands, so a country team's markets can be checked.
    campaign(10, { offer_id: 7110, brand_id: brandId(A) }),
    campaign(12, {
      offer_id: 7112,
      brand_id: brandId(S),
      countries_iso: ['SG'],
    }),
    // Decoys: the same campaign ids under the other partner, so only the
    // `source` clause of the campaign read keeps each out of it. An Accesstrade
    // row with the id of Involve campaign 1, and an Involve row with the id of
    // the Accesstrade campaign 3.
    campaign(80, { source: 'accesstrade', offer_id: 7101 }),
    campaign(81, { offer_id: 7103 }),
  ];
}

function brands(): Row[] {
  return [
    brandRow(A, 'Synthetic Brand Alpha'),
    brandRow(B, 'Synthetic Brand Beta'),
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
    brandRow(X, 'Synthetic Brand Deleted', { disabled: true }),
  ];
}

type Joined = {
  n: number;
  program: number;
  brand: number;
  brandName: string;
  countries?: string[];
  status?: 'joined' | 'undone';
};

/** A saved join, as the route writes it. `payload_hash` is a plain word. */
function joined(j: Joined): Row {
  const at = new Date('2026-11-10T05:00:00.000Z');
  return {
    _id: joinId(j.n),
    request_id: `fake-join-${String(j.n).padStart(4, '0')}`,
    payload_hash: 'seeded-without-a-digest',
    partner: 'involve',
    campaign_id: String(7100 + j.program),
    program_id: offerId(j.program),
    brand_id: brandId(j.brand),
    brand_name: j.brandName,
    countries: j.countries ?? ['TH'],
    program_before: { brand_id: null, status: 'approved', disabled: false },
    status: j.status ?? 'joined',
    joined_by: { id: 'seed-admin', label: 'seed-admin@example.invalid' },
    joined_at: at,
    ...(j.status === 'undone'
      ? {
          undone_by: { id: 'seed-admin', label: 'seed-admin@example.invalid' },
          undone_at: new Date('2026-11-12T05:00:00.000Z'),
        }
      : {}),
    createdAt: at,
    updatedAt: at,
  };
}

/**
 * Decoys every write step also seeds, and no write may read or change: a join
 * with another request id (the replay read and the undo's read by id), a route
 * of another brand to the program that is joined, and a route of the same
 * brand to another program (the two clauses of the undo's route count).
 */
const WRITE_DECOYS: { joins: Row[]; routes: Row[] } = {
  joins: [
    joined({
      n: 20,
      program: 10,
      brand: A,
      brandName: 'Synthetic Brand Alpha',
    }),
  ],
  routes: [routeRow(7, B, 1, 'TH'), routeRow(8, A, 10, 'TH')],
};

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };

describeLocalMongo(
  'admin brand join, recorded responses (#6402 Part 35)',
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
      collectionOf(BrandJoin.name),
    ];

    const { replay, connection, server } = useAdminSlice(
      'admin-brand-join',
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

    type SwitchState = 'none' | 'ready' | 'applying';
    type World = {
      offers?: Row[];
      brands?: Row[];
      routes?: Row[];
      joins?: Row[];
    };

    /** The seeds, plus rows a step adds or replaces. Run before the step. */
    async function world(
      more: World = {},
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
      await replaceRows(side, collectionOf(BrandRoute.name), more.routes ?? []);
      await replaceRows(side, collectionOf(BrandJoin.name), more.joins ?? []);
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

    const modelOf = (name: string) =>
      connection().model(name) as unknown as object;
    const rows = (model: string) => side.collection(collectionOf(model));
    const jid = (n: number) => hex(joinId(n));

    const body = (
      campaignNumber: number,
      picks: Array<[string, number]>,
      more: Row = {},
    ): Row => ({
      partner: 'involve',
      campaign_id: String(7100 + campaignNumber),
      picks: picks.map(([country, brand]) => ({
        country,
        brand_id: hex(brandId(brand)),
      })),
      request_id: 'fake-join-1001',
      ...more,
    });

    /** An unrecorded join: it makes the state a recorded step starts from. */
    async function firstJoin(sent: Row): Promise<void> {
      // Always by head office, whoever the recorded step is for.
      const res = await asCaller(caller, { scope: RECORDING_ADMIN.scope }, () =>
        request(server()).post(ROUTE).send(sent),
      );
      expect(res.status).toBe(200);
    }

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
    const seam =
      (competitor: () => Promise<unknown>): Around =>
      (go) =>
        atTheUnit(competitor, go);

    /** The writes of a unit, each as the spy that makes it fail. */
    const writes = {
      offerUpdate: (nth: number) =>
        failCalls(modelOf(Offer.name), 'updateOne', [nth]),
      // The hold of the program's legacy row (the unit's second `Offer`
      // write) fails as a store's write does, with a rejected promise: a mutant
      // that chains `.catch()` on that write is met only by a rejection, where
      // the writers here throw at the call (#6812).
      legacyRowHold: () => rejectCalls(modelOf(Offer.name), 'updateOne', [2]),
      brandUpdate: (nth: number) =>
        failCalls(modelOf(Brand.name), 'updateOne', [nth]),
      joinCreate: () => failCalls(modelOf(BrandJoin.name), 'create', [1]),
      joinFinish: () =>
        failCalls(modelOf(BrandJoin.name), 'findOneAndUpdate', [1]),
      activity: () =>
        failCalls(AdminActivityService.prototype, 'appendRequiredInTx', [1]),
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
          joins: [...WRITE_DECOYS.joins, ...(opts.more?.joins ?? [])],
          routes: [...WRITE_DECOYS.routes, ...(opts.more?.routes ?? [])],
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

    /** Worlds with a join that was made, to undo. */
    const madeJoin = (more: World & { program?: Row } = {}): World => ({
      ...more,
      offers: [
        campaign(1, { brand_id: brandId(A), ...more.program }),
        ...(more.offers ?? []),
      ],
      joins: [
        joined({
          n: 11,
          program: 1,
          brand: A,
          brandName: 'Synthetic Brand Alpha',
        }),
        ...(more.joins ?? []),
      ],
    });

    function writeSteps(label: 'legacy' | 'enforced', base: number): void {
      const once = label === 'legacy';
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
      const inUnit = once
        ? 'the-writes-before-it-are-put-back'
        : 'the-transaction-is-aborted';

      describe(`join (${label})`, () => {
        it1(1, 'joins-a-campaign-in-one-country', () =>
          join(body(1, [['TH', A]])),
        );
        it1(2, 'joins-a-campaign-in-several-countries-to-one-brand', () =>
          join(
            body(2, [
              ['TH', A],
              ['SG', A],
            ]),
          ),
        );
        it1(3, 'joins-an-accesstrade-campaign', () =>
          join(
            body(3, [['TH', B]], {
              partner: 'accesstrade',
              campaign_id: '7103',
            }),
          ),
        );
        it1(4, 'joins-an-involve-campaign-and-holds-its-legacy-row', () =>
          join(body(5, [['TH', A]])),
        );
        it1(
          5,
          'same-request-id-and-picks-answers-the-first-result',
          async () => {
            await firstJoin(body(1, [['TH', A]]));
            return join(body(1, [['TH', A]]));
          },
        );
        it1(6, 'same-request-id-with-other-picks-is-refused', async () => {
          await firstJoin(body(1, [['TH', A]]));
          return join(body(1, [['TH', B]]));
        });
        it1(7, 'picks-in-different-brands-are-refused', () =>
          join(
            body(2, [
              ['TH', A],
              ['SG', B],
            ]),
          ),
        );
        it1(8, 'campaign-with-no-row-is-not-found', () =>
          join(body(1, [['TH', A]], { campaign_id: '7999' })),
        );
        it1(9, 'campaign-already-in-a-brand-is-held', () =>
          join(body(7, [['TH', A]])),
        );
        it1(10, 'country-outside-the-campaign-is-refused', () =>
          join(body(1, [['SG', A]])),
        );
        it1(11, 'country-left-out-is-refused', () =>
          join(body(2, [['TH', A]])),
        );
        it1(12, 'unknown-brand-is-not-found', () =>
          join(body(1, [['TH', 99]])),
        );
        it1(13, 'deleted-brand-is-not-found', () => join(body(1, [['TH', X]])));
        it1(14, 'switched-off-brand-is-refused', () =>
          join(body(1, [['TH', G]])),
        );
        it1(15, 'campaign-of-a-worldwide-link-brings-every-market', () =>
          join(
            body(8, [
              ['TH', A],
              ['SG', A],
              ['MY', A],
              ['ID', A],
              ['PH', A],
              ['VN', A],
            ]),
          ),
        );
        it1(16, 'worldwide-brand-is-joined-by-head-office', () =>
          join(body(1, [['TH', D]])),
        );
        it1(
          42,
          'same-request-id-with-the-picks-in-another-order-answers-the-first-result',
          async () => {
            await firstJoin(
              body(2, [
                ['TH', A],
                ['SG', A],
              ]),
            );
            return join(
              body(2, [
                ['SG', A],
                ['TH', A],
              ]),
            );
          },
        );
        it1(
          43,
          'joins-a-campaign-that-has-no-status-and-no-switch',
          () => join(body(1, [['TH', A]])),
          { more: { offers: [without(campaign(1), 'status', 'disabled')] } },
        );
        it1(
          44,
          'joins-a-campaign-that-has-only-a-display-name',
          () => join(body(1, [['TH', A]])),
          {
            more: {
              offers: [
                without(
                  campaign(1, { offer_name_display: 'Synthetic Display 1' }),
                  'offer_name',
                ),
              ],
            },
          },
        );
        it1(
          45,
          'joins-a-campaign-that-has-no-name',
          () => join(body(1, [['TH', A]])),
          { more: { offers: [without(campaign(1), 'offer_name')] } },
        );
        it1(
          46,
          'joins-a-campaign-that-lists-its-countries-as-text-only',
          () => join(body(1, [['TH', A]])),
          {
            more: {
              offers: [
                without(
                  campaign(1, { countries: ['Thailand'] }),
                  'countries_iso',
                ),
              ],
            },
          },
        );
        it1(
          47,
          'joins-an-involve-campaign-whose-legacy-row-is-the-older-one',
          () => join(body(70, [['TH', A]])),
          {
            more: {
              // The Involve row has the higher id and is inserted first, so
              // only the sort by id makes the older legacy row the program.
              offers: [
                campaign(71, { offer_id: 7170 }),
                campaign(70, { source: undefined, offer_id: 7170 }),
              ],
            },
          },
        );
        it1(
          48,
          'country-team-joins-a-brand-that-has-no-default-country',
          () => join(body(1, [['TH', A]])),
          {
            more: {
              brands: [
                without(
                  brandRow(A, 'Synthetic Brand Alpha'),
                  'default_country',
                ),
              ],
            },
            as: THAILAND,
          },
        );
      });

      describe(`join by a country team (${label})`, () => {
        it1(
          20,
          'country-team-joins-in-its-market',
          () => join(body(1, [['TH', A]])),
          { as: THAILAND },
        );
        it1(
          21,
          'region-team-joins-a-worldwide-brand',
          () => join(body(1, [['TH', D]])),
          { as: REGION },
        );
        if (once) {
          it1(
            22,
            'country-team-is-refused-a-campaign-of-another-market',
            () => join(body(9, [['SG', S]])),
            { as: THAILAND },
          );
          it1(
            23,
            'country-team-is-refused-a-campaign-with-a-market-outside-its-own',
            () =>
              join(
                body(2, [
                  ['TH', A],
                  ['SG', A],
                ]),
              ),
            { as: THAILAND },
          );
          it1(
            24,
            'country-team-is-refused-a-worldwide-brand',
            () => join(body(1, [['TH', D]])),
            { as: THAILAND },
          );
          it1(
            25,
            'country-team-is-refused-a-brand-of-another-market',
            () => join(body(1, [['TH', S]])),
            { as: THAILAND },
          );
          it1(
            26,
            'country-team-replay-of-a-join-outside-its-markets-is-refused-with-a-code',
            async () => {
              await firstJoin(body(9, [['SG', S]]));
              return join(body(9, [['SG', S]]));
            },
            { as: THAILAND },
          );
          it1(
            27,
            'country-team-replay-with-other-picks-outside-its-markets-is-refused-plainly',
            async () => {
              await firstJoin(body(9, [['SG', S]]));
              return join(body(9, [['SG', D]]));
            },
            { as: THAILAND },
          );
        }
      });

      if (once) {
        describe('join refused before the service runs', () => {
          const refused: Array<[number, string, Row]> = [
            [
              30,
              'partner-outside-the-list-is-refused',
              body(1, [['TH', A]], { partner: 'impact' }),
            ],
            [
              31,
              'campaign-id-with-letters-is-refused',
              body(1, [['TH', A]], { campaign_id: '71O1' }),
            ],
            [32, 'no-pick-is-refused', body(1, [])],
            [
              33,
              'more-than-50-picks-are-refused',
              body(1, [], {
                picks: Array.from({ length: 51 }, (_, i) => ({
                  country: `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`,
                  brand_id: hex(brandId(A)),
                })),
              }),
            ],
            [
              34,
              'same-country-twice-is-refused',
              body(1, [
                ['TH', A],
                ['TH', A],
              ]),
            ],
            [35, 'country-in-lower-case-is-refused', body(1, [['th', A]])],
            [
              36,
              'brand-that-is-not-an-id-is-refused',
              body(1, [], {
                picks: [{ country: 'TH', brand_id: 'not-an-id' }],
              }),
            ],
            [
              37,
              'request-id-that-is-too-short-is-refused',
              body(1, [['TH', A]], { request_id: 'short' }),
            ],
            [
              38,
              'unknown-key-is-refused',
              body(1, [['TH', A]], { dry_run: true }),
            ],
            [
              39,
              'unknown-key-in-a-pick-is-refused',
              body(1, [], {
                picks: [
                  { country: 'TH', brand_id: hex(brandId(A)), logo: 'x' },
                ],
              }),
            ],
          ];
          it.each(
            refused.map(([k, what, sent]) => [name(k, what), sent] as const),
          )('%s', (full, sent) => runStep(full, () => join(sent)));
          it1(
            40,
            'viewer-is-refused-on-a-superadmin-route',
            () => join(body(1, [['TH', A]])),
            {
              as: { role: 'viewer' },
            },
          );
          it1(
            41,
            'custom-role-with-the-catalogue-permission-is-still-refused',
            () => join(body(1, [['TH', A]])),
            {
              as: {
                role: 'custom-role-recorded',
                permissions: ['brands:manage'],
              },
            },
          );
        });
      }

      describe(`join losing a race (${label})`, () => {
        it1(
          50,
          'program-changed-meanwhile-is-refused',
          () => join(body(1, [['TH', A]])),
          {
            around: seam(() =>
              rows(Offer.name).updateOne(
                { _id: offerId(1) },
                { $set: { status: 'rejected' } },
              ),
            ),
          },
        );
        it1(
          51,
          'legacy-row-put-in-a-brand-meanwhile-is-refused',
          () => join(body(5, [['TH', A]])),
          {
            around: seam(() =>
              rows(Offer.name).updateOne(
                { _id: offerId(6) },
                { $set: { brand_id: brandId(B) } },
              ),
            ),
          },
        );
        it1(
          52,
          'brand-switched-off-meanwhile-is-refused',
          () => join(body(1, [['TH', A]])),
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
          53,
          'winner-with-the-same-request-answers-its-result',
          () => join(body(1, [['TH', A]])),
          {
            around: seam(() =>
              request(server())
                .post(ROUTE)
                .send(body(1, [['TH', A]])),
            ),
          },
        );
        it1(
          54,
          'winner-with-other-picks-refuses-the-request-id',
          () => join(body(1, [['TH', A]])),
          {
            around: seam(() =>
              request(server())
                .post(ROUTE)
                .send(body(1, [['TH', B]])),
            ),
          },
        );
        it1(
          55,
          'record-with-the-same-request-id-is-held-for-the-write-and-gone-after',
          () => join(body(1, [['TH', A]])),
          {
            around: async (go) => {
              // A competitor holds the request id when the record is written,
              // and is gone when the loser looks for it.
              const create = modelOf(BrandJoin.name) as unknown as {
                create: (...args: unknown[]) => Promise<unknown>;
              };
              const original = create.create;
              // The competitor writes once: a transaction that retries after
              // the conflict then meets nothing.
              let armed = true;
              const spy = jest
                .spyOn(create, 'create')
                .mockImplementation(async function (
                  this: unknown,
                  ...args: unknown[]
                ) {
                  if (armed) {
                    armed = false;
                    await rows(BrandJoin.name).insertOne({
                      ...joined({
                        n: 90,
                        program: 1,
                        brand: B,
                        brandName: 'Synthetic Brand Beta',
                      }),
                      request_id: 'fake-join-1001',
                    });
                  }
                  try {
                    return await original.apply(this, args);
                  } catch (error) {
                    await rows(BrandJoin.name).deleteOne({ _id: joinId(90) });
                    throw error;
                  }
                });
              try {
                await go();
              } finally {
                spy.mockRestore();
              }
            },
          },
        );
      });

      describe(`undo (${label})`, () => {
        it1(60, 'puts-the-program-back-with-no-brand', () => undo(jid(11)), {
          more: madeJoin(),
        });
        it1(61, 'already-undone-answers-the-record', () => undo(jid(12)), {
          more: {
            joins: [
              joined({
                n: 12,
                program: 1,
                brand: A,
                brandName: 'Synthetic Brand Alpha',
                status: 'undone',
              }),
            ],
          },
        });
        if (once) {
          it1(62, 'id-that-is-not-an-id-is-refused', () => undo('not-an-id'));
          it1(63, 'unknown-join-is-not-found', () => undo(jid(99)));
        }
        it1(64, 'route-of-the-brand-refuses-the-undo', () => undo(jid(11)), {
          more: madeJoin({ routes: [routeRow(2, A, 1, 'TH')] }),
        });
        it1(
          65,
          'program-moved-to-another-brand-since-refuses-the-undo',
          () => undo(jid(11)),
          {
            more: madeJoin({ program: { brand_id: brandId(B) } }),
          },
        );
        it1(
          66,
          'program-state-changed-since-refuses-the-undo',
          () => undo(jid(11)),
          {
            more: madeJoin({ program: { status: 'rejected' } }),
          },
        );
        it1(67, 'program-gone-since-refuses-the-undo', () => undo(jid(11)), {
          more: {
            offers: [campaign(1, { brand_id: brandId(A) })],
            joins: [
              joined({
                n: 11,
                program: 1,
                brand: A,
                brandName: 'Synthetic Brand Alpha',
              }),
            ],
          },
          around: async (go) => {
            await rows(Offer.name).deleteOne({ _id: offerId(1) });
            await go();
          },
        });
        it1(
          68,
          'second-undo-racing-the-first-answers-the-finished-record',
          () => undo(jid(11)),
          {
            more: madeJoin(),
            around: seam(() =>
              request(server()).post(`${ROUTE}/${jid(11)}/undo`),
            ),
          },
        );
        it1(69, 'country-team-undoes-its-own-join', () => undo(jid(11)), {
          more: madeJoin(),
          as: THAILAND,
        });
        if (once) {
          it1(
            70,
            'country-team-is-refused-another-markets-join',
            () => undo(jid(13)),
            {
              more: {
                offers: [campaign(9, { brand_id: brandId(S) })],
                joins: [
                  joined({
                    n: 13,
                    program: 9,
                    brand: S,
                    brandName: 'Synthetic Brand Sigma',
                    countries: ['SG'],
                  }),
                ],
              },
              as: THAILAND,
            },
          );
          it1(
            71,
            'country-team-is-refused-undoing-into-a-worldwide-brand',
            () => undo(jid(14)),
            {
              more: {
                offers: [campaign(1, { brand_id: brandId(D) })],
                joins: [
                  joined({
                    n: 14,
                    program: 1,
                    brand: D,
                    brandName: 'Synthetic Brand Delta',
                  }),
                ],
              },
              as: THAILAND,
            },
          );
        }
        it1(
          72,
          'country-team-undo-of-a-join-whose-program-was-removed-is-refused',
          () => undo(jid(11)),
          {
            more: madeJoin(),
            as: THAILAND,
            around: async (go) => {
              await rows(Offer.name).deleteOne({ _id: offerId(1) });
              await go();
            },
          },
        );
        it1(
          73,
          'country-team-undoes-a-join-whose-brand-was-removed',
          () => undo(jid(11)),
          {
            more: {
              offers: [campaign(1, { brand_id: brandId(40) })],
              joins: [
                joined({
                  n: 11,
                  program: 1,
                  brand: 40,
                  brandName: 'Synthetic Brand Removed',
                }),
              ],
            },
            as: THAILAND,
          },
        );
        // A join record with no state kept for the program, and a program row
        // with no status and no switch: both read as null.
        const noState: World = {
          offers: [
            without(
              campaign(1, { brand_id: brandId(A) }),
              'status',
              'disabled',
            ),
          ],
          joins: [
            without(
              joined({
                n: 11,
                program: 1,
                brand: A,
                brandName: 'Synthetic Brand Alpha',
              }),
              'program_before',
            ),
          ],
        };
        it1(
          74,
          'puts-back-a-program-whose-record-kept-no-state-for-it',
          () => undo(jid(11)),
          { more: noState },
        );
        it1(
          75,
          'second-undo-meeting-a-record-flipped-by-hand-answers-the-record',
          () => undo(jid(11)),
          {
            more: madeJoin(),
            around: seam(() =>
              rows(BrandJoin.name).updateOne(
                { _id: joinId(11) },
                { $set: { status: 'undone' } },
              ),
            ),
          },
        );
        if (once) {
          it1(
            76,
            'undo-of-a-program-whose-record-kept-no-state-fails-and-the-program-is-put-back',
            () => undo(jid(11)),
            { more: noState, around: failing(writes.joinFinish) },
          );
        }
      });

      describe(`every write failing alone (${label})`, () => {
        type Point = [string, () => jest.SpyInstance];
        const cases: Array<{
          key: string;
          world?: World;
          req: () => Promise<RecordedRequest> | RecordedRequest;
          points: Point[];
        }> = [
          {
            key: 'join-a-campaign',
            req: () => join(body(1, [['TH', A]])),
            points: [
              ['program-write', () => writes.offerUpdate(1)],
              ['brand-touch', () => writes.brandUpdate(1)],
              ['join-record', writes.joinCreate],
              ['activity-row', writes.activity],
            ],
          },
          {
            key: 'join-a-campaign-with-a-legacy-row',
            req: () => join(body(5, [['TH', A]])),
            points: [
              ['program-write', () => writes.offerUpdate(1)],
              ['legacy-row-hold', writes.legacyRowHold],
              ['brand-touch', () => writes.brandUpdate(1)],
              ['join-record', writes.joinCreate],
              ['activity-row', writes.activity],
            ],
          },
          {
            key: 'undo-a-join',
            world: madeJoin(),
            req: () => undo(jid(11)),
            points: [
              ['program-write', () => writes.offerUpdate(1)],
              ['join-finish', writes.joinFinish],
              ['activity-row', writes.activity],
            ],
          },
        ];
        let k = 80;
        for (const c of cases) {
          for (const [index, [what, spy]] of c.points.entries()) {
            k += 1;
            const after =
              once && index === 0 ? 'nothing-was-written-before-it' : inUnit;
            it1(k, `${c.key}-${what}-fails-and-${after}`, c.req, {
              more: c.world,
              around: failing(spy),
            });
          }
        }
        if (once) {
          it1(
            k + 1,
            'join-a-campaign-with-a-legacy-row-record-fails-and-a-put-back-fails-too',
            () => join(body(5, [['TH', A]])),
            {
              around: failing(
                () => writes.joinCreate(),
                () => failCalls(modelOf(Offer.name), 'updateOne', [3]),
              ),
            },
          );
          it1(
            k + 2,
            'join-a-campaign-activity-row-fails-and-a-put-back-matches-nothing',
            () => join(body(1, [['TH', A]])),
            {
              around: failing(() =>
                failCalls(
                  AdminActivityService.prototype,
                  'appendRequiredInTx',
                  [1],
                  async () => {
                    await rows(Offer.name).updateOne(
                      { _id: offerId(1) },
                      { $set: { status: 'rejected' } },
                    );
                  },
                ),
              ),
            },
          );
        }
      });
    }

    // (1) NO ROW in policy_integrity_states: the legacy world.
    writeSteps('legacy', 100);

    // (2) A READY ROW at version 2: the enforced world.
    writeSteps('enforced', 400);

    // (3) A ROW THAT IS NOT READY: every write answers 503.
    describe('the integrity switch is not ready', () => {
      it('700-not-ready-join-answers-503', () =>
        runStep(
          '700-not-ready-join-answers-503',
          () => join(body(1, [['TH', A]])),
          { state: 'applying' },
        ));
      it('701-not-ready-undo-answers-503', () =>
        runStep('701-not-ready-undo-answers-503', () => undo(jid(11)), {
          more: madeJoin(),
          state: 'applying',
        }));
    });
  },
);
