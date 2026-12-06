import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { MongoRateLimitHitStore } from 'src/auth/mongo-rate-limit.store';
import { setSharedRateLimitStore } from 'src/auth/rate-limit.store';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { useAdminSlice } from 'src/test-support/admin-slice';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  mongoCommandLog,
} from 'src/test-support/recorded-service-call';

import { LandingRailMarketIndexReporter } from './landing-rail-market-index.reporter';
import { OfferModule } from './offer.module';
import { OfferService } from './offer.service';
import { SpecificPageBannerMarketIndexReporter } from './specific-page-banner-market-index.reporter';
import { withAdminGuardAccounts } from 'src/admin/user-admin/testing/with-admin-guard-accounts';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6463 Part 16: `POST /offer` (`OfferService.createAdminOffer`) after the
 * category-integrity latch, recorded on main's service before its three offer
 * calls move behind `OfferCreatePort`. `offer-admin.recorded.mongo.spec.ts`
 * (#6463 Part 3) records the legacy create (09), the missing brand (10), the
 * worldwide refusal (32) and one enforced create with a request key (34); no
 * step there takes the enforced branch with no upload and no request key
 * (`withIntegrityMutation`, `offer.service.ts:2011` on `f8209e3b1`), replays a
 * committed request key (the owner read on the primary), or shows the media
 * registry. These steps do, with the rows and the commands of the integrity
 * epoch, the categories, the registry and the media write commands.
 *
 * A request carries no file (the recorder sends JSON), so every step here
 * takes the no-upload branches; the upload branch's transaction is pinned on
 * MongoDB by `offer-create-transaction.mongo.spec.ts`. A logo or banner URL in
 * the body is a payload URL, which the run touches in the registry (#4971).
 *
 * Media write commands carry a random attempt token, which reads
 * `<random uuid>`. The clock is frozen and the ObjectId generator is pinned
 * before each step, so a minted `_id` is the same on every run.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

@Module({
  imports: [LegalDocumentModule, OfferModule, MemberGuardAccountsModule],
})
class OfferCreateRecordedModule {}

const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const idAt = (seconds: number) => Types.ObjectId.createFromTime(seconds);

const TH_OFFER = idAt(1_700_316_010);
const VN_OFFER = idAt(1_700_316_011);
const SHOPPING = idAt(1_700_316_030);
const FASHION = idAt(1_700_316_031);
const STATE_ID = idAt(1_700_316_040);
const LOGO_ROW = idAt(1_700_316_050);
const BANNER_ROW = idAt(1_700_316_051);
const DELETING_ROW = idAt(1_700_316_052);

const TRACKING = 'https://example.com/recorded-create';
const LOGO_URL = 'https://media.example/brands/p16-logo.png';
const BANNER_URL = 'https://media.example/brand-banners/p16-banner.png';
const DELETING_URL = 'https://media.example/brands/p16-deleting.png';
const UNTRACKED_URL = 'https://media.example/brands/p16-untracked.png';
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/offer-create',
);

const COMMANDS = [
  'offers',
  'categories',
  'policy_integrity_states',
  'policy_media_asset_registry',
  'policy_media_write_commands',
  'policy_media_cleanup',
] as const;

const CHANGED = [
  'offers',
  'categories',
  'policy_integrity_states',
  'policy_media_asset_registry',
  'policy_media_write_commands',
] as const;

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const BOOTSTRAP_WORK: Array<[object, string]> = [
  [OfferService.prototype, 'migrateLegacyOfferIndex'],
  [LandingRailMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [SpecificPageBannerMarketIndexReporter.prototype, 'ensureMarketUniqueIndex'],
  [CountriesService.prototype, 'seedCompiledCountries'],
];

const caller = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  email: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A random attempt token reads `<random uuid>`; every other value stays. */
function redactUuids(value: unknown): unknown {
  if (typeof value === 'string') {
    return UUID.test(value) ? '<random uuid>' : value;
  }
  if (Array.isArray(value)) return value.map(redactUuids);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = redactUuids(inner);
    }
    return out;
  }
  return value;
}

function redacted(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    end: async () => redactUuids(await source.end()),
  };
}

function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 6, 4, 6, 3]);
  objectId.index = 0;
}

/** The offer `_id` main derives from an explicit request key. */
function ownerIdForRequestKey(requestKey: string): Types.ObjectId {
  return new Types.ObjectId(
    createHash('sha256')
      .update(`gogocash:offer-create-owner:v1:${requestKey}`)
      .digest('hex')
      .slice(0, 24),
  );
}

function registryRow(
  id: Types.ObjectId,
  url: string,
  state: 'active' | 'deleting',
  slot: string,
) {
  const sha = createHash('sha256').update(slot).digest('hex');
  return {
    _id: id,
    url_hash: createHash('sha256').update(url).digest('hex'),
    url,
    state,
    revision: 1,
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: `offer-create:recorded:${slot}`,
    owner_attempt_token: `recorded-attempt-${slot}`,
    bucket: 'media',
    object_key: `brands/recorded/${slot}/${sha}.png`,
    content_sha256: sha,
    original_name: `${slot}.png`,
    content_type: 'image/png',
    createdAt: FROZEN,
    updatedAt: FROZEN,
  };
}

function offerRow(
  id: Types.ObjectId,
  name: string,
  extra: Record<string, unknown> = {},
) {
  return {
    _id: id,
    offer_id: 701,
    merchant_id: 801,
    offer_name: name,
    offer_name_display: name,
    source: 'involve',
    status: 'approved',
    disabled: false,
    countries: 'Thailand',
    countries_iso: ['TH'],
    categories: 'Shopping',
    createdAt: FROZEN,
    updatedAt: FROZEN,
    ...extra,
  };
}

async function seed(connection: Connection): Promise<void> {
  for (const name of [
    'offers',
    'categories',
    'policy_integrity_states',
    'policy_media_asset_registry',
    'policy_media_write_commands',
    'policy_media_cleanup',
    'admin_activity_events',
    'rate_limit_hits',
  ]) {
    await connection.collection(name).deleteMany({});
  }
  await connection.collection('categories').insertMany([
    {
      _id: SHOPPING,
      name: 'Shopping',
      name_normalized: 'shopping',
      lifecycle_status: 'active',
      revision: 1,
      sort_order: 1,
      createdAt: FROZEN,
      updatedAt: FROZEN,
    },
    {
      _id: FASHION,
      name: 'Fashion',
      name_normalized: 'fashion',
      lifecycle_status: 'active',
      revision: 1,
      sort_order: 2,
      createdAt: FROZEN,
      updatedAt: FROZEN,
    },
  ]);
  // Two offers stored before any create: an owner read by id must pass them.
  await connection.collection('offers').insertMany([
    offerRow(TH_OFFER, 'Thai Shop'),
    offerRow(VN_OFFER, 'Vietnam Shop', {
      offer_id: 702,
      merchant_id: 802,
      countries: 'Vietnam',
      countries_iso: ['VN'],
    }),
  ]);
  await connection
    .collection('policy_media_asset_registry')
    .insertMany([
      registryRow(LOGO_ROW, LOGO_URL, 'active', 'logo'),
      registryRow(BANNER_ROW, BANNER_URL, 'active', 'banner'),
      registryRow(DELETING_ROW, DELETING_URL, 'deleting', 'deleting'),
    ]);
  // The ready v2 latch: every create below takes the enforced branch.
  await connection.collection('policy_integrity_states').insertOne({
    _id: STATE_ID,
    key: 'category-integrity',
    migration_version: 2,
    status: 'ready',
    write_epoch: 0,
    applied_at: FROZEN,
    createdAt: FROZEN,
    updatedAt: FROZEN,
  });
}

const post = (urlPath: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path: urlPath,
  body,
});

const createBody = (extra: Record<string, unknown> = {}) => ({
  brand_name: 'Recorded Create',
  affiliate_tracking_link: TRACKING,
  ...extra,
});

describeLocalMongo(
  'admin offer create after the latch, recorded (#6463 Part 16)',
  () => {
    jest.setTimeout(120_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useAdminSlice('offer-create', baseMongoUri!, {
      module: withAdminGuardAccounts(OfferCreateRecordedModule),
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: BOOTSTRAP_WORK,
      env: RECORDED_ENV,
      newRowsIn: [],
      effects: {
        warnings: loggerWarningLog(),
        commands: redacted(mongoCommandLog(() => connection(), COMMANDS)),
        ...Object.fromEntries(
          CHANGED.map((collection) => [
            collection,
            redacted(changedRowsIn(() => connection(), collection)),
          ]),
        ),
      },
    });
    connection = started.connection;
    const { replay, server } = started;

    async function record(
      name: string,
      req: RecordedRequest,
      status: number,
    ): Promise<void> {
      await replay(name, req);
      const saved = JSON.parse(
        readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
      ) as { response: { status: number } };
      expect(saved.response.status).toBe(status);
    }

    /** The same create, sent before the step's own request (not recorded). */
    async function sendFirst(body: Record<string, unknown>): Promise<void> {
      const res = await request(server()).post('/offer').send(body);
      expect(res.status).toBe(201);
    }

    beforeAll(async () => {
      const store = new MongoRateLimitHitStore(connection());
      await store.ensureIndexes();
      setSharedRateLimitStore(store);
      // Integrity collections ship with autoIndex off; the fence checks
      // their indexes before an enforced write.
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
    });

    beforeEach(async () => {
      jest.restoreAllMocks();
      await seed(connection());
      resetMintedObjectIds();
    });

    // No upload and no request key: the fenced run without the media write
    // (`withIntegrityMutation` when recorded, `withIntegrityMutationWithTx`
    // since the move), and the owner id is minted. The logo URL fills the four
    // logo fields (the request DTO takes no banner text), so the run touches
    // it once; the banner row is not touched.
    it('01-enforced-no-key-payload-urls', () =>
      record(
        '01-enforced-no-key-payload-urls',
        post('/offer', createBody({ logo: LOGO_URL })),
        201,
      ));

    // No logo or banner text: every URL field is empty, so nothing is touched.
    it('02-enforced-no-key-no-urls', () =>
      record('02-enforced-no-key-no-urls', post('/offer', createBody()), 201));

    // A blank request key is no request key: the same run as 01.
    it('03-enforced-blank-key', () =>
      record(
        '03-enforced-blank-key',
        post('/offer', createBody({ request_key: '   ', logo: LOGO_URL })),
        201,
      ));

    // A payload URL the registry does not know is not touched; the create goes on.
    it('04-enforced-no-key-untracked-url', () =>
      record(
        '04-enforced-no-key-untracked-url',
        post('/offer', createBody({ logo: UNTRACKED_URL })),
        201,
      ));

    // A payload URL being deleted is refused inside the run, after the epoch
    // write and the category touch: the run is undone, and no offer is stored.
    it('05-enforced-no-key-deleting-url', () =>
      record(
        '05-enforced-no-key-deleting-url',
        post('/offer', createBody({ logo: DELETING_URL })),
        409,
      ));

    // A request key and no upload: the durable media write (`execute` when
    // recorded, `executeWithTx` since the move), with no planned asset. The
    // owner id comes from the key.
    it('06-enforced-key-no-upload', () =>
      record(
        '06-enforced-key-no-upload',
        post(
          '/offer',
          createBody({ request_key: 'offer-p16-create-06', logo: LOGO_URL }),
        ),
        201,
      ));

    // The key is used trimmed: the owner id and the command are the trimmed key's.
    it('07-enforced-padded-key', () =>
      record(
        '07-enforced-padded-key',
        post('/offer', createBody({ request_key: '  offer-p16-padded-07  ' })),
        201,
      ));

    // The same request again: its command is committed, so the answer is the
    // owner read back from the primary, and nothing is written.
    it('08-enforced-key-replay', async () => {
      const body = createBody({
        request_key: 'offer-p16-replay-08',
        logo: LOGO_URL,
      });
      await sendFirst(body);
      await record('08-enforced-key-replay', post('/offer', body), 201);
    });

    // A committed command whose offer is gone: the owner read finds nothing,
    // so the write answers 409 REQUEST_ALREADY_SAVED and writes nothing.
    it('09-enforced-key-committed-owner-missing', async () => {
      const body = createBody({ request_key: 'offer-p16-gone-09' });
      await sendFirst(body);
      await connection()
        .collection('offers')
        .deleteOne({ _id: ownerIdForRequestKey('offer-p16-gone-09') });
      await record(
        '09-enforced-key-committed-owner-missing',
        post('/offer', body),
        409,
      );
    });

    // The key again with another payload: 409 REQUEST_KEY_REUSED, and the
    // owner is not read.
    it('10-enforced-key-reused-other-payload', async () => {
      await sendFirst(createBody({ request_key: 'offer-p16-reused-10' }));
      await record(
        '10-enforced-key-reused-other-payload',
        post(
          '/offer',
          createBody({
            request_key: 'offer-p16-reused-10',
            brand_name: 'Another Brand',
          }),
        ),
        409,
      );
    });

    // A named policy category: the run assigns it and stores its id.
    it('11-enforced-no-key-policy-category', () =>
      record(
        '11-enforced-no-key-policy-category',
        post(
          '/offer',
          createBody({
            policy_category_id: FASHION.toHexString(),
            categories: 'Fashion',
          }),
        ),
        201,
      ));
  },
);
