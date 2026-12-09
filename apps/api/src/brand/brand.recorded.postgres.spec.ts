import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  Injectable,
  Module,
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import { map } from 'rxjs/operators';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';
import { CountriesService } from 'src/countries/countries.service';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { type RecordedRequest } from 'src/test-support/recorded-response';
import {
  assertReplayedAll,
  bootPgTestServer,
  createPgHttpApp,
  describeWhenPg,
  RECORDED_NOW,
  replayPgHttpRecording,
  saveEnv,
  withBrokenPgTable,
} from 'src/affiliate/testing/networks-recorded.postgres';

import { BrandCountriesService } from './brand-countries.service';
import { BrandModule } from './brand.module';
import {
  seedBrandRowPg,
  seedProgramRowPg,
} from './testing/brand-postgres-seed';
import { brandMediaStandIn } from './testing/recorded-brand-media';
import { A, B, hex, I, O } from './testing/recorded-brand-rows';

const DIR = join(__dirname, '../test-support/recorded/brand');
const SCHEMA = 'public';

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(source).sort()) {
    sorted[key] = sortedKeys(source[key]);
  }
  return sorted;
}

@Injectable()
class StableUpsertBody implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<{
      method?: string;
      path?: string;
    }>();
    const method = String(req.method ?? '').toUpperCase();
    const path = String(req.path ?? '');
    const unstable =
      (method === 'PUT' && path.endsWith('/routes')) ||
      (method === 'POST' && path.endsWith('/product-imports'));
    if (!unstable) return next.handle();
    return next
      .handle()
      .pipe(
        map((body: unknown) => sortedKeys(JSON.parse(JSON.stringify(body)))),
      );
  }
}

@Module({
  imports: [LegalDocumentModule, BrandModule],
  providers: [{ provide: APP_INTERCEPTOR, useClass: StableUpsertBody }],
})
class BrandRecordedModule {}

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

const hqScope = { kind: 'hq' };
const caller: Record<string, unknown> = {
  sub: 'recorder-admin',
  username: 'recorder@example.invalid',
  email: 'recorder@example.invalid',
  role: 'superadmin',
  scope: hqScope,
};
const countryCaller = {
  sub: 'recorder-admin',
  username: 'recorded-operator',
  role: 'superadmin',
  scope: hqScope,
};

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
  }
}

const g = (path: string): RecordedRequest => ({ method: 'GET', path });
const send = (
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): RecordedRequest => ({
  method,
  path,
  ...(body === undefined ? {} : { body }),
});

type Step = [string, RecordedRequest, Who?];

const alpha = hex(B.alpha);
const middle = hex(B.middle);
const taken = hex(B.taken);
const routed = hex(B.routed);
const imports = hex(B.imports);
const warn = hex(B.warn);
const missing = hex(A.absent);
const clean = hex(B.clean);
const linked = hex(B.linked);
const switched = hex(B.switched);
const globalId = hex(B.global);
const mediaId = hex(B.media);
const offerId = hex(O.alphaTh);
const importOffer = hex(O.importOffer);
const newer = hex(I.newer);
const older = hex(I.older);
const rejectedImport = hex(I.rejected);
const IMPACT = 'https://shop.example/c/6999675/1/16372';
const manualAttach = {
  source: 'manual',
  sync_mode: 'manual',
  tracking_link: 'https://shop.example/manual',
  countries: ['Thailand'],
  priority: 10,
};
const bulkRow = {
  brand_name: '87 Bulk Shop',
  tracking_link: IMPACT,
  campaign_id: 16372,
};
const routeBody = {
  integration_id: offerId,
  country: 'Thailand',
  priority: 4,
  enabled: true,
};
const stageBody = {
  integration_id: importOffer,
  external_product_id: 'sku-staged',
  partner_title: 'Staged Title',
};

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

const WRITES: Step[] = [
  [
    '144-create-found',
    send('POST', '/brand', { brand_name: 'Recorded Create' }),
  ],
  ['145-create-missing-name', send('POST', '/brand', {})],
  [
    '146-create-name-derives-no-slug',
    send('POST', '/brand', { brand_name: '!!!' }),
  ],
  [
    '147-create-direct-media-refused',
    send('POST', '/brand', {
      brand_name: 'Media Url',
      logo: 'https://cdn.example/logo.png',
    }),
  ],
  [
    '148-create-global-without-country',
    send('POST', '/brand', { brand_name: 'Global Bare', is_global: true }),
  ],
  [
    '149-create-out-of-scope-country',
    send('POST', '/brand', {
      brand_name: 'Vn Create',
      default_country: 'Vietnam',
    }),
    'th',
  ],
  [
    '150-create-viewer-forbidden',
    send('POST', '/brand', { brand_name: 'Viewer Create' }),
    'viewer',
  ],
  [
    '151-create-custom-role-missing-permission',
    send('POST', '/brand', { brand_name: 'Bare Clerk' }),
    'clerkBare',
  ],
  [
    '152-create-custom-role-with-permission',
    send('POST', '/brand', { brand_name: 'Clerk Create' }),
    'clerk',
  ],
  [
    '153-update-found',
    send('PATCH', `/brand/${clean}`, { description: 'Recorded description' }),
  ],
  [
    '154-update-missing',
    send('PATCH', `/brand/${missing}`, { description: 'Gone' }),
  ],
  [
    '155-update-invalid-id',
    send('PATCH', '/brand/not-an-id', { description: 'Bad' }),
  ],
  [
    '156-update-out-of-scope',
    send('PATCH', `/brand/${middle}`, { description: 'Nope' }),
    'th',
  ],
  [
    '157-update-global-by-country-team',
    send('PATCH', `/brand/${globalId}`, { description: 'Nope' }),
    'th',
  ],
  [
    '158-update-empty-slug',
    send('PATCH', `/brand/${clean}`, { brand_slug: '   ' }),
  ],
  [
    '159-update-direct-media-refused',
    send('PATCH', `/brand/${clean}`, { logo: 'https://cdn.example/logo.png' }),
  ],
  [
    '160-update-viewer-forbidden',
    send('PATCH', `/brand/${clean}`, { description: 'Nope' }),
    'viewer',
  ],
  [
    '161-countries-found',
    send('PUT', `/brand/${clean}/countries`, { countries: ['TH'] }),
  ],
  [
    '162-countries-missing-brand',
    send('PUT', `/brand/${missing}/countries`, { countries: ['TH'] }),
  ],
  [
    '163-countries-bad-code',
    send('PUT', `/brand/${clean}/countries`, { countries: ['ZZ'] }),
  ],
  [
    '164-countries-invalid-id',
    send('PUT', '/brand/not-an-id/countries', { countries: ['TH'] }),
  ],
  [
    '165-countries-out-of-scope',
    send('PUT', `/brand/${middle}/countries`, { countries: ['VN'] }),
    'th',
  ],
  [
    '166-countries-unchanged',
    send('PUT', `/brand/${alpha}/countries`, { countries: ['TH'] }),
  ],
  [
    '167-countries-viewer-forbidden',
    send('PUT', `/brand/${clean}/countries`, { countries: ['TH'] }),
    'viewer',
  ],
  ['168-media-existing-brand-no-file', send('POST', `/brand/${mediaId}/media`)],
  ['169-media-missing-brand', send('POST', `/brand/${missing}/media`)],
  ['170-media-invalid-id', send('POST', '/brand/not-an-id/media')],
  ['171-media-out-of-scope', send('POST', `/brand/${middle}/media`), 'th'],
  [
    '172-media-viewer-forbidden',
    send('POST', `/brand/${mediaId}/media`),
    'viewer',
  ],
  [
    '173-attach-found',
    send('POST', `/brand/${alpha}/integrations`, manualAttach),
  ],
  [
    '174-attach-missing-brand',
    send('POST', `/brand/${missing}/integrations`, manualAttach),
  ],
  [
    '175-attach-invalid-id',
    send('POST', '/brand/not-an-id/integrations', manualAttach),
  ],
  [
    '176-attach-negative-cap',
    send('POST', `/brand/${alpha}/integrations`, {
      ...manualAttach,
      max_cap: -1,
    }),
  ],
  [
    '177-attach-missing-link',
    send('POST', `/brand/${alpha}/integrations`, {
      source: 'manual',
      sync_mode: 'manual',
      countries: ['Thailand'],
    }),
  ],
  [
    '178-attach-viewer-forbidden',
    send('POST', `/brand/${alpha}/integrations`, manualAttach),
    'viewer',
  ],
  [
    '179-update-integration-found',
    send('PATCH', `/brand/${alpha}/integrations/${offerId}`, {
      commission_store: 4,
    }),
  ],
  [
    '180-update-integration-missing',
    send('PATCH', `/brand/${alpha}/integrations/${missing}`, {
      commission_store: 4,
    }),
  ],
  [
    '181-update-integration-empty',
    send('PATCH', `/brand/${alpha}/integrations/${offerId}`, {}),
  ],
  [
    '182-update-integration-negative-cap',
    send('PATCH', `/brand/${alpha}/integrations/${offerId}`, { max_cap: -1 }),
  ],
  [
    '183-update-integration-viewer-forbidden',
    send('PATCH', `/brand/${alpha}/integrations/${offerId}`, {
      commission_store: 4,
    }),
    'viewer',
  ],
  [
    '184-sync-not-managed',
    send('POST', `/brand/${alpha}/integrations/${offerId}/sync`),
  ],
  [
    '185-sync-missing',
    send('POST', `/brand/${alpha}/integrations/${missing}/sync`),
  ],
  [
    '186-sync-invalid-id',
    send('POST', '/brand/not-an-id/integrations/not-an-id/sync'),
  ],
  [
    '187-sync-viewer-forbidden',
    send('POST', `/brand/${alpha}/integrations/${offerId}/sync`),
    'viewer',
  ],
  ['188-route-found', send('PUT', `/brand/${alpha}/routes`, routeBody)],
  [
    '189-route-missing-integration',
    send('PUT', `/brand/${alpha}/routes`, {
      ...routeBody,
      integration_id: missing,
    }),
  ],
  [
    '190-route-blank-country',
    send('PUT', `/brand/${alpha}/routes`, { ...routeBody, country: '   ' }),
  ],
  [
    '191-route-invalid-body',
    send('PUT', `/brand/${alpha}/routes`, { country: 'Thailand' }),
  ],
  [
    '192-route-viewer-forbidden',
    send('PUT', `/brand/${alpha}/routes`, routeBody),
    'viewer',
  ],
  [
    '193-stage-found',
    send('POST', `/brand/${imports}/product-imports`, stageBody),
  ],
  [
    '194-stage-missing-integration',
    send('POST', `/brand/${imports}/product-imports`, {
      ...stageBody,
      integration_id: missing,
    }),
  ],
  [
    '195-stage-invalid-body',
    send('POST', `/brand/${imports}/product-imports`, {
      partner_title: 'No ids',
    }),
  ],
  [
    '196-stage-viewer-forbidden',
    send('POST', `/brand/${imports}/product-imports`, stageBody),
    'viewer',
  ],
  [
    '197-review-reject-found',
    send('POST', `/brand/${imports}/product-imports/${newer}/review`, {
      action: 'reject',
      rejection_reason: 'Not a fit',
    }),
  ],
  [
    '198-review-already-reviewed',
    send('POST', `/brand/${imports}/product-imports/${rejectedImport}/review`, {
      action: 'reject',
    }),
  ],
  [
    '199-review-missing',
    send('POST', `/brand/${imports}/product-imports/${missing}/review`, {
      action: 'reject',
    }),
  ],
  [
    '200-review-approve-without-product',
    send('POST', `/brand/${imports}/product-imports/${older}/review`, {
      action: 'approve',
    }),
  ],
  [
    '201-review-invalid-action',
    send('POST', `/brand/${imports}/product-imports/${newer}/review`, {
      action: 'hold',
    }),
  ],
  [
    '202-review-support-forbidden',
    send('POST', `/brand/${imports}/product-imports/${newer}/review`, {
      action: 'reject',
    }),
    'support',
  ],
  [
    '203-review-custom-role-missing-permission',
    send('POST', `/brand/${imports}/product-imports/${newer}/review`, {
      action: 'reject',
    }),
    'clerkBare',
  ],
  [
    '204-review-custom-role-with-permission',
    send('POST', `/brand/${imports}/product-imports/${older}/review`, {
      action: 'reject',
      rejection_reason: 'Clerk rejected',
    }),
    'clerk',
  ],
  [
    '205-switch-off-found',
    send('PATCH', `/brand/${alpha}/switch`, {
      on: false,
      reason: 'Paused for the recording',
    }),
  ],
  [
    '206-switch-on-found',
    send('PATCH', `/brand/${switched}/switch`, { on: true }),
  ],
  [
    '207-switch-off-missing-reason',
    send('PATCH', `/brand/${alpha}/switch`, { on: false }),
  ],
  [
    '208-switch-already-off',
    send('PATCH', `/brand/${switched}/switch`, { on: false, reason: 'Again' }),
  ],
  [
    '209-switch-missing-brand',
    send('PATCH', `/brand/${missing}/switch`, { on: false, reason: 'Gone' }),
  ],
  [
    '210-switch-invalid-id',
    send('PATCH', '/brand/not-an-id/switch', { on: false, reason: 'Bad' }),
  ],
  [
    '211-switch-out-of-scope',
    send('PATCH', `/brand/${middle}/switch`, { on: false, reason: 'Nope' }),
    'th',
  ],
  [
    '212-switch-viewer-forbidden',
    send('PATCH', `/brand/${alpha}/switch`, { on: false, reason: 'Nope' }),
    'viewer',
  ],
  ['213-delete-found', send('DELETE', `/brand/${clean}`)],
  ['214-delete-blocked-by-link', send('DELETE', `/brand/${linked}`)],
  [
    '215-delete-force-support-forbidden',
    send('DELETE', `/brand/${linked}?force=true`),
    'support',
  ],
  [
    '216-delete-force-superadmin',
    send('DELETE', `/brand/${linked}?force=true`),
  ],
  [
    '217-delete-force-spelling-yes-is-not-force',
    send('DELETE', `/brand/${linked}?force=yes`),
  ],
  [
    '218-delete-force-spaced-true',
    send('DELETE', `/brand/${linked}?force=%20TRUE%20`),
  ],
  ['219-delete-missing', send('DELETE', `/brand/${missing}`)],
  ['220-delete-invalid-id', send('DELETE', '/brand/not-an-id')],
  ['221-delete-out-of-scope', send('DELETE', `/brand/${middle}`), 'th'],
  ['222-delete-viewer-forbidden', send('DELETE', `/brand/${clean}`), 'viewer'],
  [
    '223-bulk-preview-invalid-empty',
    send('POST', '/brand/bulk-attach-tracking/preview', { rows: [] }),
  ],
  [
    '224-bulk-preview-missing-brand',
    send('POST', '/brand/bulk-attach-tracking/preview', {
      rows: [{ brand_name: 'No Such Bulk' }],
    }),
  ],
  [
    '225-bulk-preview-found',
    send('POST', '/brand/bulk-attach-tracking/preview', { rows: [bulkRow] }),
  ],
  [
    '226-bulk-commit-invalid-empty',
    send('POST', '/brand/bulk-attach-tracking/commit', { rows: [] }),
  ],
  [
    '227-bulk-commit-found',
    send('POST', '/brand/bulk-attach-tracking/commit', { rows: [bulkRow] }),
  ],
  [
    '228-bulk-preview-viewer-forbidden',
    send('POST', '/brand/bulk-attach-tracking/preview', { rows: [bulkRow] }),
    'viewer',
  ],
];

const t0 = new Date('2026-11-15T05:00:00.000Z');
const at = (minutes: number) => new Date(t0.getTime() + minutes * 60_000);
const oid = (n: number): Types.ObjectId =>
  new Types.ObjectId(n.toString(16).padStart(24, '0'));
const R = { decoy: oid(201), high: oid(202), low: oid(203) };

describeWhenPg('brand routes recorded PG parity (#6464)', () => {
  jest.setTimeout(180_000);
  const replayed = new Set<string>();
  const restoreEnv = saveEnv([
    'DATA_STORE',
    'POSTGRES_URL',
    'BRAND_AFFILIATE_INDEXES_READY',
    'R2_PUBLIC_BASE_URL',
    'R2_TRUSTED_EXTRA_ORIGINS',
  ]);
  let pool: Pool;
  let db: PgQueryExecutor;
  let stopPg: () => Promise<void>;
  let app: INestApplication;
  let closeApp: () => Promise<void>;
  let recordCountryCommands = false;

  async function reseedPg(): Promise<void> {
    await db.execute(
      pgSql`TRUNCATE ${pgTable('brands', SCHEMA)}, ${pgTable('offers', SCHEMA)}, ${pgTable('brand_routes', SCHEMA)}, ${pgTable('affiliate_product_imports', SCHEMA)}, ${pgTable('brand_groupings', SCHEMA)}, ${pgTable('admin_activity_events', SCHEMA)}`,
    );

    const brand = (
      id: Types.ObjectId,
      name: string,
      slug: string,
      extra: Record<string, unknown> = {},
    ) => ({
      _id: id,
      brand_name: name,
      brand_slug: slug,
      default_country: 'Thailand',
      is_global: false,
      disabled: false,
      route_mode: 'legacy',
      categories: [],
      description: '',
      createdAt: at(1),
      updatedAt: at(1),
      ...extra,
    });

    for (const row of [
      brand(B.bulkDecoy, '87 Bulk Shop', 'bulk-decoy', { disabled: true }),
      brand(B.decoy, '00 Decoy', 'decoy-slug', {
        disabled: true,
        former_slugs: ['alpha-old'],
      }),
      brand(B.zebra, '30 Zebra', 'zebra-shop'),
      brand(B.empty, '50 Empty', 'empty-shop'),
      brand(B.global, '40 Global', 'global-shop', { is_global: true }),
      brand(B.routed, '55 Routed', 'routed-shop', {
        route_mode: 'route-priority',
        default_country: 'Vietnam',
      }),
      brand(B.switched, '60 Switched', 'switched-shop', {
        disabled: true,
        switched_off: {
          reason: 'Paused',
          by_id: 'recorder-admin',
          by: 'recorder@example.invalid',
          at: at(3),
          offer_ids: [O.switched],
        },
      }),
      brand(B.linked, '70 Linked', 'linked-shop'),
      brand(B.clean, '80 Clean', 'clean-shop'),
      brand(B.taken, '85 Taken', 'taken-brand', { shop_slug: 'taken-shop' }),
      brand(B.bulk, '87 Bulk Shop', 'bulk-shop'),
      brand(B.imports, '88 Imports', 'imports-shop'),
      brand(B.media, '89 Media', 'media-shop'),
      brand(B.warn, '92 Warn', 'warn-shop'),
      brand(B.alpha, '10 Alpha', 'alpha-shop', {
        former_slugs: ['alpha-old'],
        countries: ['TH'],
      }),
      brand(B.middle, '20 Middle', 'middle-shop', {
        default_country: 'Vietnam',
      }),
    ]) {
      await seedBrandRowPg(db, SCHEMA, row);
    }

    const offer = (
      id: Types.ObjectId,
      brandId: Types.ObjectId | undefined,
      name: string,
      iso: 'TH' | 'VN',
      extra: Record<string, unknown> = {},
    ) => ({
      _id: id,
      ...(brandId ? { brand_id: brandId } : {}),
      offer_id: Number.parseInt(id.toHexString().slice(-6), 16),
      merchant_id: 700000 + Number.parseInt(id.toHexString().slice(-4), 16),
      offer_name: name,
      offer_name_display: name,
      partner_display_name: name,
      source: 'manual',
      status: 'approved',
      disabled: false,
      partner_availability: 'available',
      cashback_allowed: true,
      countries: iso === 'VN' ? 'Vietnam' : 'Thailand',
      countries_iso: [iso],
      currency: 'THB',
      tracking_link: 'https://shop.example/tracked',
      sync_mode: 'manual',
      createdAt: at(2),
      updatedAt: at(2),
      ...extra,
    });
    const candidate = (
      id: Types.ObjectId,
      name: string,
      extra: Record<string, unknown> = {},
    ) =>
      offer(id, undefined, name, 'TH', {
        source: 'involve',
        status: 'pending_review',
        sync_mode: 'managed',
        ...extra,
      });

    for (const row of [
      offer(O.decoy, B.alpha, '00 Decoy Variant', 'TH', { disabled: true }),
      offer(O.alphaVn, B.alpha, '90 Alpha Vietnam', 'VN'),
      offer(O.alphaTh, B.alpha, '10 Alpha Thailand', 'TH'),
      offer(O.zebraTh, B.zebra, '30 Zebra Thailand', 'TH'),
      offer(O.middleVn, B.middle, '20 Middle Vietnam', 'VN'),
      offer(O.routeDecoy, B.routed, '00 Decoy Route', 'TH', { disabled: true }),
      offer(O.routeHigh, B.routed, '90 High Priority', 'TH'),
      offer(O.routeLow, B.routed, '10 Low Priority', 'TH'),
      offer(O.linked, B.linked, '70 Linked Offer', 'TH'),
      offer(O.switched, B.switched, '60 Hidden Offer', 'TH', {
        disabled: true,
      }),
      offer(O.importOffer, B.imports, '88 Import Offer', 'TH'),
      candidate(O.candLinked, '000 Linked Decoy', { brand_id: B.alpha }),
      candidate(O.candManual, '001 Manual Decoy', { sync_mode: 'manual' }),
      candidate(O.candUnavailable, '002 Unavailable Decoy', {
        partner_availability: 'unavailable',
      }),
      candidate(O.candRejected, '003 Rejected Decoy', { status: 'rejected' }),
      candidate(O.candOther, '004 Other Source Decoy', { source: 'manual' }),
      candidate(O.candZulu, '900 Zulu Candidate'),
      candidate(O.candAlpha, '100 Alpha Candidate'),
    ]) {
      await seedProgramRowPg(db, SCHEMA, row);
    }

    for (const route of [
      {
        id: R.decoy,
        brand: B.routed,
        intId: O.routeDecoy,
        prio: 0,
        en: false,
        min: 1,
      },
      {
        id: R.high,
        brand: B.routed,
        intId: O.routeHigh,
        prio: 9,
        en: true,
        min: 1,
      },
      {
        id: R.low,
        brand: B.routed,
        intId: O.routeLow,
        prio: 5,
        en: true,
        min: 9,
      },
    ]) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".brand_routes (
           id, brand_id, integration_id, country, priority, enabled, created_at, updated_at
         ) VALUES ($1, $2, $3, 'Thailand', $4, $5, $6::timestamptz, $6::timestamptz)`,
        [
          route.id.toHexString(),
          route.brand.toHexString(),
          route.intId.toHexString(),
          route.prio,
          route.en,
          at(route.min).toISOString(),
        ],
      );
    }

    for (const imp of [
      {
        id: I.other,
        brand: B.alpha,
        ext: 'sku-newer',
        title: '00 Other Brand',
        st: 'pending_review',
        min: 50,
      },
      {
        id: I.rejected,
        brand: B.imports,
        ext: 'sku-rejected',
        title: '00 Rejected',
        st: 'rejected',
        min: 40,
      },
      {
        id: I.older,
        brand: B.imports,
        ext: 'sku-older',
        title: '20 Older',
        st: 'pending_review',
        min: 10,
      },
      {
        id: I.newer,
        brand: B.imports,
        ext: 'sku-newer',
        title: '10 Newer',
        st: 'pending_review',
        min: 30,
      },
    ]) {
      const intId = imp.brand.equals(B.imports) ? O.importOffer : O.alphaTh;
      await pool.query(
        `INSERT INTO "${SCHEMA}".affiliate_product_imports (
           id, brand_id, integration_id, external_product_id, partner_title,
           status, partner_availability, partner_last_synced_at,
           partner_last_sync_state, created_at, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'unknown', $7::timestamptz, 'succeeded', $7::timestamptz, $7::timestamptz)`,
        [
          imp.id.toHexString(),
          imp.brand.toHexString(),
          intId.toHexString(),
          imp.ext,
          imp.title,
          imp.st,
          at(imp.min).toISOString(),
        ],
      );
    }

    const insertGrouping = async (
      id: Types.ObjectId,
      reqId: string,
      status: string,
      country: string,
      appliedMin: number,
      brandAfter: Record<string, unknown>,
      links: Array<{
        offer_id: Types.ObjectId;
        before_brand_id: Types.ObjectId;
      }>,
    ) => {
      await pool.query(
        `INSERT INTO "${SCHEMA}".brand_groupings (
           id, request_id, payload_hash, country, brand_id, brand_created,
           links, brand_after, status, applied_by, applied_at, created_at, updated_at
         ) VALUES ($1, $2, 'recorded', $3, $4, false, $5::jsonb, $6::jsonb, $7, '{}'::jsonb, $8::timestamptz, $9::timestamptz, $9::timestamptz)`,
        [
          id.toHexString(),
          reqId,
          country,
          B.alpha.toHexString(),
          JSON.stringify(
            links.map((l) => ({
              offer_id: l.offer_id.toHexString(),
              before_brand_id: l.before_brand_id.toHexString(),
            })),
          ),
          JSON.stringify(brandAfter),
          status,
          at(appliedMin).toISOString(),
          at(1).toISOString(),
        ],
      );
    };

    await insertGrouping(
      oid(400),
      'grouping-decoy-undone',
      'undone',
      'TH',
      100,
      { brand_name: '00 Decoy Group' },
      [{ offer_id: O.linked, before_brand_id: B.warn }],
    );
    await insertGrouping(
      oid(399),
      'grouping-decoy-other-brand',
      'applied',
      'VN',
      99,
      { brand_name: '00 Other Brand Group' },
      [{ offer_id: O.linked, before_brand_id: B.alpha }],
    );
    for (let i = 0; i < 21; i += 1) {
      await insertGrouping(
        oid(401 + i),
        `grouping-warn-${i}`,
        'applied',
        'TH',
        i,
        { brand_name: `Into ${String(i).padStart(2, '0')}` },
        [{ offer_id: O.linked, before_brand_id: B.warn }],
      );
    }
  }

  beforeAll(async () => {
    process.env.DATA_STORE = 'postgres';
    process.env.POSTGRES_URL =
      'postgres://testuser:testpass@127.0.0.1:5432/test?sslmode=require';
    process.env.BRAND_AFFILIATE_INDEXES_READY = 'true';

    jest.useFakeTimers({
      doNotFake: [
        'nextTick',
        'setImmediate',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'performance',
      ],
    });
    jest.setSystemTime(RECORDED_NOW);

    const pg = await bootPgTestServer(SCHEMA);
    pool = pg.pool;
    db = toPgExecutor(pool);
    stopPg = pg.stop;

    const built = await createPgHttpApp({
      pool,
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        BrandRecordedModule,
      ],
      guards: [AuthAdminGuard],
      get user() {
        return recordCountryCommands ? countryCaller : caller;
      },
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      overrideProviders: [
        { token: StoredMediaService, useValue: brandMediaStandIn },
      ],
    });
    app = built.app;
    closeApp = built.close;
  });

  const NOT_POSTGRES = [
    // brand.service.ts (founder-locked) and brand-countries.service.ts still call
    // categoryIntegrity.withIntegrityMutation -> mongoSessionOf(tx), which throws
    // "not a MongoDB transaction token" when DATA_STORE=postgres.
    '235-countries-enforced-commits-from-missing-list',
    '236-countries-enforced-rolls-back-both-writes',
    '237-countries-enforced-rival-wins',
    '239-countries-enforced-rival-fills-missing-list',
    '241-countries-rival-sets-missing-list-to-null',
    '242-countries-rival-removes-existing-list',
    '243-create-enforced-commits-in-the-transaction',
    '244-create-enforced-rolls-back-after-the-brand-write',
    '245-create-enforced-slug-race-retries-into-the-slug-check',
    '246-create-legacy-duplicate-slug-race',
    '247-create-with-three-files-commits',
    '248-create-with-logo-rolls-back-after-the-brand-write',
    '249-create-with-logo-slug-race-retries-into-the-slug-check',
    '250-create-with-logo-lost-commit-answer-reads-the-brand',
    '251-media-three-files-commits',
    '252-media-committed-key-replays-the-brand',
    '253-media-logo-rolls-back-after-the-brand-write',
    '254-media-brand-deleted-before-the-commit',
    '255-create-enforced-duplicate-key-when-the-check-misses',
    '256-create-with-logo-duplicate-key-when-the-check-misses',
  ];

  afterAll(async () => {
    jest.useRealTimers();
    restoreEnv();
    try {
      await closeApp?.();
      assertReplayedAll(DIR, replayed, NOT_POSTGRES);
    } finally {
      await stopPg?.();
    }
  });

  beforeEach(async () => {
    asWho('hq');
    await reseedPg();
  });

  async function play(name: string, req: RecordedRequest) {
    pinObjectIds();
    const rec = JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8')) as {
      response?: { body?: unknown };
    };
    const expectedBody = rec.response?.body as
      Record<string, unknown> | undefined;
    await replayPgHttpRecording({
      app,
      dir: DIR,
      name,
      req,
      replayed,
      normalizeBody: (body) => {
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return body;
        }
        const out = { ...(body as Record<string, unknown>) };
        if (
          expectedBody &&
          typeof expectedBody === 'object' &&
          !Array.isArray(expectedBody)
        ) {
          if (expectedBody.__v === 0 && out.__v === undefined) {
            out.__v = 0;
          }
          if (
            Array.isArray(out.upsize_product_types) &&
            out.upsize_product_types.length === 0 &&
            expectedBody.upsize_product_types === undefined
          ) {
            delete out.upsize_product_types;
          }
        }
        return out;
      },
    });
  }

  it.each(STEPS)('%s', async (name, req, who) => {
    asWho(who);
    await play(name, req);
  });

  it.each(WRITES.map((step) => [step[0], step[1], step[2] ?? 'hq'] as Step))(
    '%s',
    async (name, req, who) => {
      asWho(who);
      await play(name, req);
    },
  );

  it('143-candidates-limit-plus-one-skips-linked-decoy', async () => {
    await pool.query(`DELETE FROM "${SCHEMA}".offers WHERE brand_id IS NULL`);
    for (let i = 500; i >= 0; i -= 1) {
      const name = `n${String(i).padStart(3, '0')}`;
      await seedProgramRowPg(db, SCHEMA, {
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
        createdAt: RECORDED_NOW,
        updatedAt: RECORDED_NOW,
      });
    }
    asWho('hq');
    await play(
      '143-candidates-limit-plus-one-skips-linked-decoy',
      g('/brand/integration-candidates'),
    );
  });

  const withFlagOff = async (run: () => Promise<void>) => {
    const previous = process.env.BRAND_AFFILIATE_INDEXES_READY;
    delete process.env.BRAND_AFFILIATE_INDEXES_READY;
    try {
      await run();
    } finally {
      if (previous === undefined) {
        delete process.env.BRAND_AFFILIATE_INDEXES_READY;
      } else {
        process.env.BRAND_AFFILIATE_INDEXES_READY = previous;
      }
    }
  };

  it('229-countries-registry-store-failure', async () => {
    asWho('hq');
    await withBrokenPgTable(pool, SCHEMA, 'countries', () =>
      play(
        '229-countries-registry-store-failure',
        send('PUT', `/brand/${clean}/countries`, { countries: ['TH'] }),
      ),
    );
  });

  it('230-attach-routing-flag-off', async () => {
    await withFlagOff(async () => {
      asWho('hq');
      await play(
        '230-attach-routing-flag-off',
        send('POST', `/brand/${alpha}/integrations`, manualAttach),
      );
    });
  });

  it('231-route-routing-flag-off', async () => {
    await withFlagOff(async () => {
      asWho('hq');
      await play(
        '231-route-routing-flag-off',
        send('PUT', `/brand/${alpha}/routes`, routeBody),
      );
    });
  });

  it('232-stage-routing-flag-off', async () => {
    await withFlagOff(async () => {
      asWho('hq');
      await play(
        '232-stage-routing-flag-off',
        send('POST', `/brand/${imports}/product-imports`, stageBody),
      );
    });
  });

  it('233-bulk-preview-routing-flag-off', async () => {
    await withFlagOff(async () => {
      asWho('hq');
      await play(
        '233-bulk-preview-routing-flag-off',
        send('POST', '/brand/bulk-attach-tracking/preview', {
          rows: [bulkRow],
        }),
      );
    });
  });

  it('234-bulk-commit-routing-flag-off', async () => {
    await withFlagOff(async () => {
      asWho('hq');
      await play(
        '234-bulk-commit-routing-flag-off',
        send('POST', '/brand/bulk-attach-tracking/commit', {
          rows: [bulkRow],
        }),
      );
    });
  });

  describe('brand countries writes (#6464 Part 3)', () => {
    const setCountries = (id: string, countries: string[]) =>
      send('PUT', `/brand/${id}/countries`, { countries });
    const integrity = () => app.get(CategoryIntegrityService);

    afterEach(async () => {
      await pool.query(
        `DELETE FROM "${SCHEMA}".policy_integrity_states WHERE id = $1`,
        [A.absent.toHexString()],
      );
    });

    async function playCountries(name: string, req: RecordedRequest) {
      recordCountryCommands = true;
      try {
        await play(name, req);
      } finally {
        recordCountryCommands = false;
      }
    }

    // Enforced integrity-fence brand writes (235-237, 239, 241-242) are listed
    // in NOT_POSTGRES because brand.service.ts / brand-countries.service.ts
    // call withIntegrityMutation -> mongoSessionOf(tx).
    async function playCountryRace(
      name: string,
      id: string,
      rival: () => Promise<unknown>,
    ) {
      const service = integrity();
      const write = service.withNormalWrite.bind(service);
      const race = jest
        .spyOn(service, 'withNormalWrite')
        .mockImplementationOnce(async (branches) => {
          await rival();
          return write(branches);
        });
      try {
        await playCountries(name, setCountries(id, ['TH', 'VN']));
      } finally {
        race.mockRestore();
      }
    }

    function rivalSave(id: string, countries: readonly string[]) {
      return app
        .get(BrandCountriesService)
        .setCountries(id, countries, HQ_ACCESS, {
          id: 'recorded-rival',
          label: 'Recorded rival',
        });
    }

    it('238-countries-legacy-same-list-retry', async () => {
      await playCountryRace('238-countries-legacy-same-list-retry', alpha, () =>
        rivalSave(alpha, ['TH', 'VN']),
      );
    });

    it('240-countries-exact-list-write-keeps-decoy', async () => {
      await pool.query(
        `UPDATE "${SCHEMA}".brands SET countries = $1::text[], countries_kind = 'array', countries_raw = NULL WHERE id = $2`,
        [['TH'], B.middle.toHexString()],
      );
      await playCountries(
        '240-countries-exact-list-write-keeps-decoy',
        setCountries(middle, ['TH', 'VN']),
      );
    });
  });

  // Enforced create/media writes (243-256) are listed in NOT_POSTGRES because
  // brand.service.ts (founder-locked) calls categoryIntegrity.withIntegrityMutation
  // -> mongoSessionOf(tx).
});
