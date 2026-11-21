import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection, type Model } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminRoleModule } from 'src/admin/roles/admin-role.module';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { OptimiseService } from 'src/optimise/optimise.service';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import {
  RECORDING_ADMIN,
  commandLog,
  pinObjectIds,
  rowChanges,
  type Row,
} from '../brand-grouping/testing/recorded-effects';
import {
  asCaller,
  failCalls,
  setStepClock,
} from '../brand-grouping/testing/recording-kit';
import { brandId, offerId, SEEDED_AT } from '../testing/offer-routes-app';
import { FindCampaignController } from './find-campaign.controller';
import { FIND_CAMPAIGN_PORT_PROVIDER } from './find-campaign.mongo.adapter';
import { FindCampaignService } from './find-campaign.service';

/**
 * #6402 Part 36: what `POST /admin/find-campaign` answers, recorded on today's
 * code before Part 41 moves `find-campaign/` behind the data-access layer. The
 * route reads the partner rows a pasted tracking link matches, the manual
 * programmes that already hold it, and the holder's brand; it writes nothing,
 * so every step also pins that no row changed and no audit row was added.
 *
 * The controller and the service are listed in `AdminModule` and have no
 * module of their own, so a small module here wires exactly them, the real
 * `AdminScopeModule` and `AdminRoleModule`, and the Offer and Brand models.
 * Optimise's live campaign read is a stand-in (`OptimiseService`): it records
 * the campaign id it was asked for and answers what the step gives it, so no
 * step calls the partner.
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on `offers` and `brands`; every row change in
 * those two collections; the new rows in `admin_activity_events`; every log
 * line; and the calls to the Optimise stand-in. Everything is synthetic: a
 * host is `<name>.example.invalid`, a name is "Synthetic ...".
 */
const optimiseCalls = callLog();
let optimiseAnswer: () => Promise<Row | null> = async () => null;

@Module({
  imports: [
    AdminScopeModule,
    AdminRoleModule,
    MongooseModule.forFeature([
      { name: Offer.name, schema: OfferSchema },
      { name: Brand.name, schema: BrandSchema },
    ]),
  ],
  controllers: [FindCampaignController],
  providers: [
    FindCampaignService,
    FIND_CAMPAIGN_PORT_PROVIDER,
    RolesGuard,
    {
      provide: OptimiseService,
      useValue: {
        findOfferByOfferId: async (offerId: number) => {
          optimiseCalls.record('findOfferByOfferId', offerId);
          return optimiseAnswer();
        },
      },
    },
  ],
})
class FindCampaignRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const caller: Row = structuredClone(RECORDING_ADMIN);
const SUPPORT = { role: 'support' };
const VIEWER = { role: 'viewer' };
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };

const find = (partner: string, link: string): RecordedRequest => ({
  method: 'POST',
  path: '/admin/find-campaign',
  body: { partner, link },
});

const FREE_LINK = 'https://shop.example.invalid/c/alpha?aff=1';
const LEGACY_LINK = 'https://legacy.example.invalid/c/beta';
const HELD_LINK = 'https://held.example.invalid/c/gamma';
const DELETED_LINK = 'https://deleted.example.invalid/c/delta';
const PAUSED_LINK = 'https://paused.example.invalid/c/epsilon';
const ABROAD_LINK = 'https://abroad.example.invalid/c/zeta';
const ABROAD_ONLY_LINK = 'https://abroad-only.example.invalid/c/eta';
const MANUAL_LINK = 'https://manual.example.invalid/c/theta?x=1';
const MANUAL_ABROAD_LINK = 'https://manual-abroad.example.invalid/c/iota';
const OPTIMISE_LINK = 'https://optimise.example.invalid/c/kappa';
const TWO_HOLDERS_LINK = 'https://two-holders.example.invalid/c/lambda';
const THREE_HOLDERS_LINK = 'https://three-holders.example.invalid/c/mu';
const SPARSE_LINK = 'https://sparse.example.invalid/c/nu';

/** A row without the listed keys (a stored row that never had them). */
function without(fields: Row, ...keys: string[]): Row {
  const copy = { ...fields };
  for (const key of keys) delete copy[key];
  return copy;
}

/** One partner row; a campaign Find can return. */
function row(n: number, fields: Row): Row {
  return {
    _id: offerId(n),
    offer_id: 5000 + n,
    merchant_id: 5000 + n,
    offer_name: `Synthetic Campaign ${n}`,
    countries: 'Thailand',
    countries_iso: ['TH'],
    commissions: [{ Commission: '4%' }],
    tracking_days: 30,
    confirm_days: 60,
    currency: 'THB',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...fields,
  };
}

function brand(n: number, name: string, fields: Row = {}): Row {
  return {
    _id: brandId(n),
    brand_name: name,
    brand_slug: `synthetic-brand-${n}`,
    description: '',
    disabled: false,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...fields,
  };
}

const BRANDS: Row[] = [
  brand(1, 'Synthetic Live Brand'),
  // Deleted: switched off with no switch-off record.
  brand(2, 'Synthetic Deleted Brand', { disabled: true }),
  // Switched off: it keeps its record and can come back, so it is named.
  brand(3, 'Synthetic Paused Brand', {
    disabled: true,
    switched_off: {
      reason: 'Paused for a synthetic review',
      by_id: 'seed-admin',
      by: 'seed-admin@example.invalid',
      at: SEEDED_AT,
      offer_ids: [],
    },
  }),
  brand(4, 'Synthetic Manual Brand'),
];

/**
 * The seeds. Each decoy differs from a found row in one clause: another
 * partner with the same link, a legacy row with no partner (found for Involve
 * only), a manual row of another partner or with no brand.
 */
function seeds(): Row[] {
  return [
    // Decoy (clause `source`): AccessTrade, the same link as row 1.
    row(3, {
      source: 'accesstrade',
      tracking_link: FREE_LINK,
      offer_name: 'Synthetic Wrong Partner',
    }),
    row(1, {
      source: 'involve',
      tracking_link: FREE_LINK,
      offer_name: 'Synthetic Free Campaign - CPS',
      partner_display_name: 'Synthetic Free Campaign',
      partner_description: 'Cashback is allowed on every order.',
      commission_tracking: 'CPS',
      max_cap: 150,
      categories: 'Synthetic Category',
      validation_terms: 25,
      payment_terms: 55,
    }),
    // A legacy row with no `source`: read for Involve through the null branch.
    row(2, {
      tracking_link: LEGACY_LINK,
      offer_name: 'Synthetic Legacy Campaign',
    }),
    row(4, {
      source: 'involve',
      tracking_link: HELD_LINK,
      brand_id: brandId(1),
    }),
    row(5, {
      source: 'involve',
      tracking_link: DELETED_LINK,
      brand_id: brandId(2),
    }),
    row(6, {
      source: 'involve',
      tracking_link: PAUSED_LINK,
      brand_id: brandId(3),
    }),
    // Held in Singapore, with a free row of the same link.
    row(7, {
      source: 'involve',
      tracking_link: ABROAD_LINK,
      brand_id: brandId(1),
      countries: 'Singapore',
      countries_iso: ['SG'],
    }),
    row(8, {
      source: 'involve',
      tracking_link: ABROAD_LINK,
      offer_name: 'Synthetic Free Twin',
    }),
    // Held in Singapore, and no free row.
    row(9, {
      source: 'involve',
      tracking_link: ABROAD_ONLY_LINK,
      brand_id: brandId(1),
      countries: 'Singapore',
      countries_iso: ['SG'],
      partner_display_name: 'Synthetic Abroad Partner Name',
      partner_description: 'Cashback is not allowed.',
      description: 'Synthetic description the partner did not write.',
    }),
    // The manual link: a free synced row, then the manual decoys (lower ids,
    // so a holder read that lost a clause would name them first), then the
    // manual holder.
    row(10, {
      source: 'involve',
      tracking_link: MANUAL_LINK,
      offer_name: 'Synthetic Synced For Manual',
    }),
    // Decoy (clause `source: 'manual'`): another partner, in a brand.
    row(11, {
      source: 'accesstrade',
      tracking_link: MANUAL_LINK,
      brand_id: brandId(1),
    }),
    // Decoy (clause `brand_id: { $ne: null }`): manual, in no brand.
    row(12, { source: 'manual', tracking_link: MANUAL_LINK }),
    // Decoy (the host pre-filter): manual, in a brand, on another host.
    row(13, {
      source: 'manual',
      tracking_link: 'https://elsewhere.example.invalid/c/theta?x=1',
      brand_id: brandId(1),
    }),
    row(14, {
      source: 'manual',
      tracking_link: `  ${MANUAL_LINK.replace('https://', 'https://www.')}  `,
      brand_id: brandId(4),
      offer_name: 'Synthetic Manual Holder',
    }),
    // A manual holder outside a Thailand team's markets.
    row(15, { source: 'involve', tracking_link: MANUAL_ABROAD_LINK }),
    row(16, {
      source: 'manual',
      tracking_link: MANUAL_ABROAD_LINK,
      brand_id: brandId(4),
      countries: 'Singapore',
      countries_iso: ['SG'],
    }),
    row(17, {
      source: 'optimise',
      offer_id: 917,
      tracking_link: OPTIMISE_LINK,
      offer_name: 'Synthetic Optimise Campaign',
    }),
    // Two holders of one link, inserted newest first: the oldest is named.
    row(19, {
      source: 'involve',
      tracking_link: TWO_HOLDERS_LINK,
      brand_id: brandId(3),
    }),
    row(18, {
      source: 'involve',
      tracking_link: TWO_HOLDERS_LINK,
      brand_id: brandId(1),
    }),
  ];
}

type Step = {
  offers?: Row[];
  brands?: Row[];
  as?: Row;
  optimise?: () => Promise<Row | null>;
  around?: (go: () => Promise<void>) => Promise<void>;
};

describeLocalMongo(
  'admin find campaign, recorded responses (#6402 Part 36)',
  () => {
    jest.setTimeout(180_000);
    let side: Connection;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const offers = () => connection().model(Offer.name) as Model<Offer>;
    const brands = () => connection().model(Brand.name) as Model<Brand>;
    const collections = () => [
      collectionOf(Offer.name),
      collectionOf(Brand.name),
    ];

    const { replay, connection } = useAdminSlice(
      'admin-find-campaign',
      baseMongoUri!,
      {
        module: FindCampaignRecordedModule,
        guards: [AuthAdminGuard],
        user: caller,
        env: { JWT_ADMIN_SECRET: 'recorded-secret' },
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections),
          rows: rowChanges(() => side, collections),
          logs: everyLogEffect(),
          optimise: optimiseCalls.source,
        },
      },
    );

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
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
    });

    afterAll(async () => {
      await side?.close();
    });

    async function seed(collection: string, rows: Row[]): Promise<void> {
      await side.collection(collection).deleteMany({});
      if (rows.length > 0) {
        await side
          .collection(collection)
          .insertMany(rows.map((r) => ({ ...r })));
      }
    }

    const step = (name: string, req: RecordedRequest, opts: Step = {}) =>
      it(name, async () => {
        await seed(collectionOf(Offer.name), opts.offers ?? seeds());
        await seed(collectionOf(Brand.name), opts.brands ?? BRANDS);
        optimiseAnswer = opts.optimise ?? (async () => null);
        pinObjectIds();
        setStepClock(name, STEP_BASE);
        await asCaller(caller, { ...SUPPORT, ...(opts.as ?? {}) }, async () => {
          const go = () => replay(name, req);
          await (opts.around ? opts.around(go) : go());
        });
      });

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

    // --- the role and permission gates --------------------------------------
    step('01-viewer-is-refused', find('involve', FREE_LINK), { as: VIEWER });
    step(
      '02-custom-role-without-brands-manage-is-refused',
      find('involve', FREE_LINK),
      {
        as: { role: 'synthetic-custom-role', permissions: ['brands:view'] },
      },
    );
    step(
      '03-custom-role-with-brands-manage-is-let-in',
      find('involve', FREE_LINK),
      {
        as: { role: 'synthetic-custom-role', permissions: ['brands:manage'] },
      },
    );

    // --- the request -----------------------------------------------------------
    step('05-an-unknown-partner-is-refused', find('synthetic', FREE_LINK));
    step('06-an-empty-link-is-refused', find('involve', ''));
    step(
      '07-a-link-over-2048-characters-is-refused',
      find('involve', `https://shop.example.invalid/${'a'.repeat(2030)}`),
    );
    step(
      '08-impact-is-not-supported-and-reads-nothing',
      find('impact', FREE_LINK),
    );

    // --- the partner rows --------------------------------------------------------
    step(
      '10-involve-finds-a-campaign-no-brand-holds',
      find('involve', FREE_LINK),
    );
    step(
      '11-the-pasted-link-may-add-www-a-trailing-slash-and-more-parameters',
      find(
        'involve',
        'https://WWW.shop.example.invalid/c/alpha/?aff=1&utm=synthetic',
      ),
    );
    step(
      '12-a-link-missing-a-stored-parameter-is-not-found',
      find('involve', 'https://shop.example.invalid/c/alpha'),
    );
    step(
      '13-involve-reads-a-legacy-row-with-no-partner',
      find('involve', LEGACY_LINK),
    );
    step(
      '14-accesstrade-does-not-read-a-legacy-row',
      find('accesstrade', LEGACY_LINK),
    );
    step('15-accesstrade-finds-its-own-row', find('accesstrade', FREE_LINK));
    step(
      '16-a-link-nobody-stores-is-not-found',
      find('involve', 'https://nobody.example.invalid/c/x'),
    );
    step(
      '17-a-row-with-an-empty-or-no-link-is-never-read',
      find('involve', FREE_LINK),
      {
        offers: [
          row(30, { source: 'involve', tracking_link: '' }),
          row(31, { source: 'involve' }),
          row(32, { source: 'involve', tracking_link: 42 }),
        ],
      },
    );

    // --- who holds the link -------------------------------------------------------
    step(
      '20-a-live-brand-holds-the-link-and-is-named',
      find('involve', HELD_LINK),
    );
    step(
      '21-a-deleted-brand-holds-the-link-and-is-not-named',
      find('involve', DELETED_LINK),
    );
    step(
      '22-a-switched-off-brand-holds-the-link-and-is-named',
      find('involve', PAUSED_LINK),
    );
    step(
      '23-country-team-held-abroad-sees-the-free-row-and-no-name',
      find('involve', ABROAD_LINK),
      { as: THAILAND },
    );
    step(
      '24-country-team-held-abroad-with-no-free-row-sees-partner-fields-only',
      find('involve', ABROAD_ONLY_LINK),
      { as: THAILAND },
    );
    step(
      '25-head-office-sees-the-holder-abroad',
      find('involve', ABROAD_ONLY_LINK),
    );
    step(
      '26-the-oldest-of-two-holders-is-named',
      find('involve', TWO_HOLDERS_LINK),
    );
    step(
      '27-a-manual-programme-in-a-brand-holds-the-link',
      find('involve', MANUAL_LINK),
    );
    step(
      '28-country-team-a-manual-holder-abroad-is-taken-and-not-named',
      find('involve', MANUAL_ABROAD_LINK),
      { as: THAILAND },
    );
    step(
      '29-head-office-names-the-manual-holder-abroad',
      find('involve', MANUAL_ABROAD_LINK),
    );

    step(
      '35-the-oldest-of-three-holders-is-named',
      find('involve', THREE_HOLDERS_LINK),
      {
        offers: [
          row(42, {
            source: 'involve',
            tracking_link: THREE_HOLDERS_LINK,
            brand_id: brandId(3),
          }),
          row(40, {
            source: 'involve',
            tracking_link: THREE_HOLDERS_LINK,
            brand_id: brandId(1),
          }),
          row(41, {
            source: 'involve',
            tracking_link: THREE_HOLDERS_LINK,
            brand_id: brandId(4),
          }),
        ],
      },
    );
    step(
      '36-a-campaign-with-sparse-partner-fields',
      find('involve', SPARSE_LINK),
      {
        offers: [
          without(
            row(43, {
              source: 'involve',
              tracking_link: SPARSE_LINK,
              offer_id: ' 5099 ',
              offer_name: 42,
              countries: ['Thailand'],
              commissions: '4%',
              validation_terms: 21,
              payment_terms: 45,
              commission_tracking: '   ',
              description: 'Synthetic description about shipping times.',
            }),
            'tracking_days',
            'confirm_days',
            'currency',
          ),
        ],
      },
    );
    step('37-a-campaign-with-a-blank-text-id', find('involve', SPARSE_LINK), {
      offers: [
        row(44, {
          source: 'involve',
          tracking_link: SPARSE_LINK,
          offer_id: '   ',
        }),
      ],
    });
    step(
      '38-a-holder-with-no-programme-name-is-named-by-its-display-name',
      find('involve', SPARSE_LINK),
      {
        offers: [
          without(
            row(45, {
              source: 'involve',
              tracking_link: SPARSE_LINK,
              brand_id: brandId(5),
              offer_name_display: 'Synthetic Display Only',
            }),
            'offer_name',
          ),
        ],
        brands: [...BRANDS, without(brand(5, ''), 'brand_name')],
      },
    );
    step(
      '39-a-holder-with-no-name-at-all-is-named-by-its-id',
      find('involve', SPARSE_LINK),
      {
        offers: [
          without(
            row(46, {
              source: 'involve',
              tracking_link: SPARSE_LINK,
              brand_id: brandId(1),
            }),
            'offer_name',
          ),
        ],
      },
    );
    step(
      '44-country-team-held-abroad-with-no-partner-name-sees-an-empty-name',
      find('involve', SPARSE_LINK),
      {
        as: THAILAND,
        offers: [
          row(47, {
            source: 'involve',
            tracking_link: SPARSE_LINK,
            brand_id: brandId(1),
            countries: 'Singapore',
            countries_iso: ['SG'],
          }),
        ],
      },
    );
    step(
      '45-a-link-matches-only-on-its-own-host-path-and-protocol',
      find('involve', 'https://root.example.invalid'),
      {
        offers: [
          row(48, { source: 'involve', tracking_link: '   ' }),
          row(49, {
            source: 'involve',
            tracking_link: 'ftp://root.example.invalid/',
          }),
          row(50, {
            source: 'involve',
            tracking_link: 'https://root.example.invalid/other',
          }),
          row(51, {
            source: 'involve',
            tracking_link: 'https://root.example.invalid/',
            offer_name: 'Synthetic Root',
          }),
        ],
      },
    );

    // --- Optimise's live cashback rule ----------------------------------------------
    step(
      '30-optimise-live-campaign-allows-cashback',
      find('optimise', OPTIMISE_LINK),
      {
        optimise: async () => ({ cashback: true }),
      },
    );
    step(
      '31-optimise-live-campaign-prohibits-cashback',
      find('optimise', OPTIMISE_LINK),
      {
        optimise: async () => ({ cashback: false }),
      },
    );
    step(
      '32-optimise-live-campaign-says-nothing-on-cashback',
      find('optimise', OPTIMISE_LINK),
      {
        optimise: async () => ({ offer_id: 917 }),
      },
    );
    step(
      '33-optimise-live-campaign-is-missing',
      find('optimise', OPTIMISE_LINK),
    );
    step(
      '34-optimise-live-read-throws-and-the-campaign-is-still-found',
      find('optimise', OPTIMISE_LINK),
      {
        optimise: async () => {
          throw new Error('optimise stand-in refused');
        },
      },
    );

    // --- store failures ----------------------------------------------------------------
    step(
      '40-the-partner-row-read-fails-answers-500',
      find('involve', FREE_LINK),
      {
        around: failing(offers, 'find', [1]),
      },
    );
    step(
      '41-the-manual-holder-read-fails-answers-500',
      find('involve', MANUAL_LINK),
      {
        around: failing(offers, 'find', [2]),
      },
    );
    step('42-the-brand-read-fails-answers-500', find('involve', HELD_LINK), {
      around: failing(brands, 'findOne', [1]),
    });
  },
);
