import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Module } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { checkEveryStepReplayed } from 'src/test-support/recorded-boot';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { OfferModule } from './offer.module';
import {
  bootPgOfferApp,
  describePgOfferRecorded,
  insertPgCategory,
  insertPgOffer,
  pgOfferRecordedHttp,
} from './testing/postgres-offer-recording-kit';

/**
 * PG19 recorded parity for `POST /offer` (`OfferService.createAdminOffer`)
 * after the category-integrity latch (#6463 Part 16).
 */
@Module({
  imports: [
    LegalDocumentModule,
    OfferModule,
    AdminGuardAccountsModule,
    MemberGuardAccountsModule,
  ],
})
class OfferCreatePgRecordedModule {}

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

const RECORDED_ENV = {
  HOME_FEED_ENABLED: undefined,
  CF_EDGE_SECRET: 'recorded-cf-edge-secret',
  E2E_DISABLE_RATE_LIMIT: undefined,
  AUTO_BRAND_CARD_TAGS_ENABLED: undefined,
  MISSING_ORDER_EVIDENCE_ENABLED: undefined,
};

const caller = {
  sub: 'recorder-admin',
  username: 'recorder@gogocash.co',
  email: 'recorder@gogocash.co',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

function resetMintedObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([1, 6, 4, 6, 3]);
  objectId.index = 0;
}

function ownerIdForRequestKey(requestKey: string): string {
  return createHash('sha256')
    .update(`gogocash:offer-create-owner:v1:${requestKey}`)
    .digest('hex')
    .slice(0, 24);
}

async function insertRegistryRow(
  pool: Pool,
  schema: string,
  id: Types.ObjectId,
  url: string,
  state: 'active' | 'deleting',
  slot: string,
): Promise<void> {
  const sha = createHash('sha256').update(slot).digest('hex');
  const urlHash = createHash('sha256').update(url).digest('hex');
  await pool.query(
    `
    INSERT INTO "${schema}".policy_media_asset_registry (
      id, url_hash, url, state, revision, provider, ownership,
      owner_key, owner_attempt_token, bucket, object_key,
      content_sha256, original_name, content_type, created_at, updated_at
    ) VALUES (
      $1, $2, $3, $4, 1, 'r2', 'command-owned',
      $5, $6, 'media', $7,
      $8, $9, 'image/png', $10::timestamptz, $10::timestamptz
    )
    `,
    [
      id.toHexString(),
      urlHash,
      url,
      state,
      `offer-create:recorded:${slot}`,
      `recorded-attempt-${slot}`,
      `brands/recorded/${slot}/${sha}.png`,
      sha,
      `${slot}.png`,
      FROZEN.toISOString(),
    ],
  );
}

function offerRow(
  id: Types.ObjectId,
  name: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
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

describePgOfferRecorded(
  'admin offer create after the latch, PG19 recorded parity (#6463 Part 16)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let closeApp: () => Promise<void>;
    let pool: Pool;
    let getServer: () => Parameters<typeof request>[0];
    let replay: (name: string, req: RecordedRequest) => Promise<void>;
    let unreplayed: (() => string[]) | undefined;

    beforeAll(async () => {
      const booted = await bootPgOfferApp({
        modules: [OfferCreatePgRecordedModule],
        guards: [AuthAdminGuard],
        user: caller,
        env: RECORDED_ENV,
        schema,
      });
      jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
      jest.setSystemTime(FROZEN);
      closeApp = booted.close;
      pool = booted.pool;
      getServer = () => booted.app.getHttpServer();
      const runner = pgOfferRecordedHttp(getServer, RECORDINGS);
      replay = runner;
      unreplayed = runner.unreplayed;
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        if (unreplayed) {
          checkEveryStepReplayed(unreplayed(), 'offer-create', undefined);
        }
      } finally {
        if (closeApp) await closeApp();
      }
    });

    beforeEach(async () => {
      jest.restoreAllMocks();
      for (const table of [
        'offers',
        'categories',
        'policy_integrity_states',
        'policy_media_asset_registry',
        'policy_media_write_commands',
        'policy_media_cleanup',
        'admin_activity_events',
      ]) {
        await pool.query(`DELETE FROM "${schema}"."${table}"`);
      }
      await insertPgCategory(pool, schema, {
        _id: SHOPPING,
        name: 'Shopping',
        name_normalized: 'shopping',
        lifecycle_status: 'active',
        revision: 1,
        sort_order: 1,
        createdAt: FROZEN,
        updatedAt: FROZEN,
      });
      await insertPgCategory(pool, schema, {
        _id: FASHION,
        name: 'Fashion',
        name_normalized: 'fashion',
        lifecycle_status: 'active',
        revision: 1,
        sort_order: 2,
        createdAt: FROZEN,
        updatedAt: FROZEN,
      });
      await insertPgOffer(pool, schema, offerRow(TH_OFFER, 'Thai Shop'));
      await insertPgOffer(
        pool,
        schema,
        offerRow(VN_OFFER, 'Vietnam Shop', {
          offer_id: 702,
          merchant_id: 802,
          countries: 'Vietnam',
          countries_iso: ['VN'],
        }),
      );
      await insertRegistryRow(
        pool,
        schema,
        LOGO_ROW,
        LOGO_URL,
        'active',
        'logo',
      );
      await insertRegistryRow(
        pool,
        schema,
        BANNER_ROW,
        BANNER_URL,
        'active',
        'banner',
      );
      await insertRegistryRow(
        pool,
        schema,
        DELETING_ROW,
        DELETING_URL,
        'deleting',
        'deleting',
      );
      await pool.query(
        `
        INSERT INTO "${schema}".policy_integrity_states (
          id, key, migration_version, status, write_epoch, applied_at, created_at, updated_at
        ) VALUES (
          $1, 'category-integrity', 2, 'ready', 0, $2::timestamptz, $2::timestamptz, $2::timestamptz
        )
        `,
        [STATE_ID.toHexString(), FROZEN.toISOString()],
      );
      resetMintedObjectIds();
    });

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

    async function sendFirst(body: Record<string, unknown>): Promise<void> {
      const res = await request(getServer()).post('/offer').send(body);
      expect(res.status).toBe(201);
    }

    it('01-enforced-no-key-payload-urls', () =>
      record(
        '01-enforced-no-key-payload-urls',
        post('/offer', createBody({ logo: LOGO_URL })),
        201,
      ));

    it('02-enforced-no-key-no-urls', () =>
      record('02-enforced-no-key-no-urls', post('/offer', createBody()), 201));

    it('03-enforced-blank-key', () =>
      record(
        '03-enforced-blank-key',
        post('/offer', createBody({ request_key: '   ', logo: LOGO_URL })),
        201,
      ));

    it('04-enforced-no-key-untracked-url', () =>
      record(
        '04-enforced-no-key-untracked-url',
        post('/offer', createBody({ logo: UNTRACKED_URL })),
        201,
      ));

    it('05-enforced-no-key-deleting-url', () =>
      record(
        '05-enforced-no-key-deleting-url',
        post('/offer', createBody({ logo: DELETING_URL })),
        409,
      ));

    it('06-enforced-key-no-upload', () =>
      record(
        '06-enforced-key-no-upload',
        post(
          '/offer',
          createBody({ request_key: 'offer-p16-create-06', logo: LOGO_URL }),
        ),
        201,
      ));

    it('07-enforced-padded-key', () =>
      record(
        '07-enforced-padded-key',
        post('/offer', createBody({ request_key: '  offer-p16-padded-07  ' })),
        201,
      ));

    it('08-enforced-key-replay', async () => {
      const body = createBody({
        request_key: 'offer-p16-replay-08',
        logo: LOGO_URL,
      });
      await sendFirst(body);
      await record('08-enforced-key-replay', post('/offer', body), 201);
    });

    it('09-enforced-key-committed-owner-missing', async () => {
      const body = createBody({ request_key: 'offer-p16-gone-09' });
      await sendFirst(body);
      await pool.query(`DELETE FROM "${schema}".offers WHERE id = $1`, [
        ownerIdForRequestKey('offer-p16-gone-09'),
      ]);
      await record(
        '09-enforced-key-committed-owner-missing',
        post('/offer', body),
        409,
      );
    });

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
