import { Module } from '@nestjs/common';
import { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { BrandModule } from './brand.module';
import {
  A,
  B,
  hex,
  reseedBrandRecordings,
} from './testing/recorded-brand-rows';

/**
 * #6464 Part 1a: what the brand read routes answer today, on a real replica
 * set, before any of this module moves. RolesGuard runs. AuthAdminGuard is
 * replaced, the same way the admin brand-page recordings do it: a signed
 * admin token is a JWT, and the secret scan refuses one in a recording.
 * Part 1b keeps the write routes.
 *
 * `npm run test:mongo -w gogocash-api -- src/brand/brand.recorded.mongo.spec.ts`
 * Record once with RECORD_RESPONSES=1. A second run must not touch the files.
 */
@Module({
  imports: [LegalDocumentModule, BrandModule],
})
class BrandRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Pins every ObjectId this process mints for the next request. */
function pinObjectIds(): void {
  const objectId = Types.ObjectId as unknown as {
    PROCESS_UNIQUE: Uint8Array;
    index: number;
  };
  objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 6, 4, 1]);
  objectId.index = 0;
}

type Who =
  'hq' | 'th' | 'viewer' | 'support' | 'clerk' | 'clerkBare' | 'empty' | 'none';

const caller: Record<string, unknown> = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  email: 'recorder@example.invalid',
  role: 'superadmin',
  scope: { kind: 'hq' },
};

const hqScope = { kind: 'hq' };

function asWho(who: Who = 'hq'): void {
  delete caller.permissions;
  switch (who) {
    case 'hq':
    case 'none':
      caller.role = 'superadmin';
      caller.scope = hqScope;
      return;
    case 'th':
      caller.role = 'superadmin';
      caller.scope = { kind: 'country', countryCodes: ['TH'] };
      return;
    case 'viewer':
      caller.role = 'viewer';
      caller.scope = hqScope;
      return;
    case 'support':
      caller.role = 'support';
      caller.scope = hqScope;
      return;
    case 'clerk':
      caller.role = 'brand-clerk';
      caller.scope = hqScope;
      caller.permissions = ['brands:manage'];
      return;
    case 'clerkBare':
      caller.role = 'brand-clerk';
      caller.scope = hqScope;
      caller.permissions = ['offers:view'];
      return;
    case 'empty':
      caller.role = 'superadmin';
      caller.scope = { kind: 'country', countryCodes: [] };
      return;
    default: {
      const neverWho: never = who;
      throw new Error(String(neverWho));
    }
  }
}

const g = (path: string): RecordedRequest => ({ method: 'GET', path });

type Step = [string, RecordedRequest, Who?];

const alpha = hex(B.alpha);
const middle = hex(B.middle);
const taken = hex(B.taken);
const routed = hex(B.routed);
const imports = hex(B.imports);
const warn = hex(B.warn);
const missing = hex(A.absent);

const STEPS: Step[] = [
  [
    '01-resolve-found-skips-disabled-decoy',
    g('/brand/resolve/alpha-shop?country=Thailand'),
    'none',
  ],
  [
    '02-resolve-former-slug',
    g('/brand/resolve/alpha-old?country=Thailand'),
    'none',
  ],
  ['03-resolve-missing-slug', g('/brand/resolve/no-such-brand'), 'none'],
  [
    '04-resolve-no-active-variants',
    g('/brand/resolve/empty-shop?country=Thailand'),
    'none',
  ],
  [
    '05-resolve-routed-lower-priority-not-insertion-order',
    g('/brand/resolve/routed-shop?country=Thailand'),
    'none',
  ],
  [
    '06-resolve-routed-missing-country',
    g('/brand/resolve/routed-shop?country=Vietnam'),
    'none',
  ],
  [
    '07-list-sort-disagrees-with-insertion-and-limit-plus-one',
    g('/brand?limit=2'),
    'hq',
  ],
  ['08-list-search-missing', g('/brand?search=NoSuchBrand'), 'hq'],
  ['09-list-page-invalid', g('/brand?page=0'), 'hq'],
  ['10-list-th-team-drops-vn-brand', g('/brand?limit=5&search=Middle'), 'th'],
  ['11-list-empty-country-set', g('/brand?limit=2'), 'empty'],
  ['12-list-without-offer-sort', g('/brand?without_offer=true&limit=2'), 'hq'],
  ['13-shop-slug-free', g('/brand/shop-slug-check?slug=free-shop'), 'hq'],
  ['14-shop-slug-taken', g('/brand/shop-slug-check?slug=taken-shop'), 'hq'],
  [
    '15-shop-slug-invalid-format',
    g('/brand/shop-slug-check?slug=Not%20A%20Slug'),
    'hq',
  ],
  ['16-shop-slug-empty', g('/brand/shop-slug-check?slug=%20%20'), 'hq'],
  [
    '17-shop-slug-own-brand-is-free',
    g(`/brand/shop-slug-check?slug=taken-shop&brand_id=${taken}`),
    'hq',
  ],
  ['18-candidates-sort-skips-decoys', g('/brand/integration-candidates'), 'hq'],
  [
    '19-candidates-search-missing',
    g('/brand/integration-candidates?search=NoSuchCandidate'),
    'hq',
  ],
  [
    '20-candidates-invalid-source',
    g('/brand/integration-candidates?source=not-a-network'),
    'hq',
  ],
  [
    '21-candidates-viewer-forbidden',
    g('/brand/integration-candidates'),
    'viewer',
  ],
  [
    '22-candidates-custom-role-with-permission-still-forbidden',
    g('/brand/integration-candidates'),
    'clerk',
  ],
  ['29-find-one-found', g(`/brand/${alpha}`), 'hq'],
  ['30-find-one-missing', g(`/brand/${missing}`), 'hq'],
  ['31-find-one-invalid-id', g('/brand/not-an-id'), 'hq'],
  ['32-find-one-out-of-scope', g(`/brand/${middle}`), 'th'],
  ['33-find-one-th-team-in-scope', g(`/brand/${alpha}`), 'th'],
  [
    '34-find-one-routes-sorted-not-insertion-order',
    g(`/brand/${routed}`),
    'hq',
  ],
  [
    '83-imports-sort-pending-not-decoys',
    g(`/brand/${imports}/product-imports?status=pending_review`),
    'hq',
  ],
  [
    '84-imports-missing-brand-empty',
    g(`/brand/${missing}/product-imports`),
    'hq',
  ],
  ['85-imports-invalid-id', g('/brand/not-an-id/product-imports'), 'hq'],
  [
    '86-imports-unknown-status-empty',
    g(`/brand/${imports}/product-imports?status=nope`),
    'hq',
  ],
  [
    '98-warnings-newest-first-limit-plus-one',
    g(`/brand/${warn}/delete-warnings`),
    'hq',
  ],
  ['99-warnings-missing', g(`/brand/${missing}/delete-warnings`), 'th'],
  ['100-warnings-invalid-id', g('/brand/not-an-id/delete-warnings'), 'hq'],
  ['101-warnings-out-of-scope', g(`/brand/${middle}/delete-warnings`), 'th'],
  [
    '102-warnings-viewer-forbidden',
    g(`/brand/${warn}/delete-warnings`),
    'viewer',
  ],
  [
    '103-warnings-custom-role-missing-permission',
    g(`/brand/${warn}/delete-warnings`),
    'clerkBare',
  ],
  [
    '104-warnings-custom-role-with-permission',
    g(`/brand/${warn}/delete-warnings`),
    'clerk',
  ],
];

describeLocalMongo(
  'brand read routes, recorded responses (#6464 Part 1a)',
  () => {
    jest.setTimeout(180_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    const started = useRecordedApp('brand', baseMongoUri!, {
      modules: [BrandRecordedModule],
      guards: [AuthAdminGuard],
      user: caller,
      mongo: { monitorCommands: true },
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      env: { BRAND_AFFILIATE_INDEXES_READY: 'true' },
      effects: {
        brands: changedRowsIn(() => connection(), 'brands'),
        offers: changedRowsIn(() => connection(), 'offers'),
        brand_routes: changedRowsIn(() => connection(), 'brand_routes'),
        affiliate_product_imports: changedRowsIn(
          () => connection(),
          'affiliate_product_imports',
        ),
        admin_activity_events: changedRowsIn(
          () => connection(),
          'admin_activity_events',
        ),
      },
    });
    connection = started.connection;
    const { replay } = started;

    beforeEach(() => {
      asWho('hq');
      return reseedBrandRecordings(connection());
    });

    const play = async (name: string, req: RecordedRequest) => {
      pinObjectIds();
      await replay(name, req);
    };

    it.each(STEPS)('%s', async (name, req, who) => {
      asWho(who);
      await play(name, req);
    });

    it('143-candidates-limit-plus-one-skips-linked-decoy', async () => {
      const db = connection().db;
      if (!db) throw new Error('no database');
      await db.collection('offers').deleteMany({
        $or: [{ brand_id: { $exists: false } }, { brand_id: null }],
      });
      const rows = [];
      for (let i = 500; i >= 0; i -= 1) {
        const name = `n${String(i).padStart(3, '0')}`;
        rows.push({
          _id: new Types.ObjectId((20_000 + i).toString(16).padStart(24, '0')),
          offer_id: 40_000 + i,
          merchant_id: 40_000 + i,
          offer_name: name,
          offer_name_display: name,
          partner_display_name: name,
          source: 'involve',
          status: 'pending_review',
          disabled: false,
          partner_availability: 'available',
          sync_mode: 'managed',
          countries: 'Thailand',
          countries_iso: ['TH'],
          createdAt: new Date('2026-11-15T05:00:00.000Z'),
          updatedAt: new Date('2026-11-15T05:00:00.000Z'),
        });
      }
      await db.collection('offers').insertMany(rows);
      asWho('hq');
      await play(
        '143-candidates-limit-plus-one-skips-linked-decoy',
        g('/brand/integration-candidates'),
      );
    });
  },
);
