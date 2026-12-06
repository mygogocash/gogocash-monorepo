import {
  Injectable,
  Module,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { Types, type Connection } from 'mongoose';
import { map } from 'rxjs/operators';

import request from 'supertest';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { CountriesService } from 'src/countries/countries.service';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from 'src/policy/policy-integrity-fence.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import type { TransactionPort } from 'src/data-access/transaction.port';
import type { PolicyMediaWritePort } from 'src/policy/policy-media-write.port';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { BrandCountriesService } from './brand-countries.service';
import { BrandReadPort } from './brand-read.port';
import { BrandModule } from './brand.module';
import { brandCountryCommands } from './testing/recorded-brand-country-commands';
import {
  BRAND_MEDIA_ORIGIN,
  brandMediaCalls,
  brandMediaCommands,
  brandMediaForm,
  brandMediaStandIn,
  pinnedUuids,
} from './testing/recorded-brand-media';
import {
  A,
  B,
  I,
  O,
  hex,
  reseedBrandRecordings,
} from './testing/recorded-brand-rows';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

/**
 * #6464 Parts 1a, 1b, 3 and 5, one replay of recorded/brand/.
 * RolesGuard runs. AuthAdminGuard is replaced: a signed admin token is a JWT,
 * and the secret scan refuses one in a recording.
 * An upsert reply lists fields in an order that changes between processes.
 * PUT /routes and POST /product-imports sort keys so the etag replays.
 * Record once with RECORD_RESPONSES=1. A second run must not touch the files.
 */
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

/** Puts the pinned id on an upsert that would otherwise let MongoDB mint one. */
function pinUpsertIds(db: Connection): void {
  for (const model of Object.values(db.models)) {
    const query = model.findOneAndUpdate;
    if ((query as { pinned?: boolean }).pinned) continue;
    const wrapped = function (
      this: unknown,
      filter: unknown,
      update: { $setOnInsert?: Record<string, unknown> } | unknown[],
      options?: { upsert?: boolean },
    ) {
      if (
        options?.upsert === true &&
        update &&
        !Array.isArray(update) &&
        update.$setOnInsert &&
        update.$setOnInsert._id === undefined
      ) {
        update = {
          ...update,
          $setOnInsert: {
            _id: new Types.ObjectId(),
            ...update.$setOnInsert,
          },
        };
      }
      return query.call(this, filter, update, options);
    };
    (wrapped as { pinned?: boolean }).pinned = true;
    model.findOneAndUpdate =
      wrapped as unknown as typeof model.findOneAndUpdate;
  }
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

describeLocalMongo(
  'brand read routes, recorded responses (#6464 Part 1a)',
  () => {
    jest.setTimeout(180_000);
    let connection: () => Connection = () => {
      throw new Error('recorded app is not started');
    };
    let recordCountryCommands = false;
    const countryCaller = {
      sub: 'recorder-admin',
      username: 'recorded-operator',
      role: 'superadmin',
      scope: hqScope,
    };
    const commands = brandCountryCommands(() => connection());
    // #6464 Part 5: the media write's commands, rows and image store calls,
    // recorded only in its own steps (undefined elsewhere, so the earlier
    // recordings keep their bytes).
    let recordMediaWrite = false;
    const mediaCommands = brandMediaCommands(() => connection());
    const mediaRows = Object.fromEntries(
      [
        'policy_media_write_commands',
        'policy_media_asset_registry',
        'policy_media_cleanup',
        'policy_integrity_states',
      ].map((name) => [name, changedRowsIn(() => connection(), name)]),
    );
    const started = useRecordedApp('brand', baseMongoUri!, {
      modules: [
        AdminGuardAccountsModule,
        MemberGuardAccountsModule,
        BrandRecordedModule,
      ],
      guards: [AuthAdminGuard],
      get user() {
        return recordCountryCommands ? countryCaller : caller;
      },
      mongo: { monitorCommands: true },
      bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
      // No step before Part 5's reaches the image store.
      providers: [[StoredMediaService, brandMediaStandIn]],
      env: { BRAND_AFFILIATE_INDEXES_READY: 'true' },
      effects: {
        countryCommands: {
          begin: () => (recordCountryCommands ? commands.begin() : undefined),
          end: () => (recordCountryCommands ? commands.end() : undefined),
        },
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
        mediaWrite: {
          begin: async () => {
            if (!recordMediaWrite) return;
            for (const source of Object.values(mediaRows)) {
              await source.begin();
            }
            brandMediaCalls.source.begin();
            mediaCommands.begin();
          },
          end: async () => {
            if (!recordMediaWrite) return undefined;
            const sent = mediaCommands.end();
            const rows: Record<string, unknown> = {};
            for (const [name, source] of Object.entries(mediaRows)) {
              rows[name] = await source.end();
            }
            // A store error names the database, which is new on every run.
            return JSON.parse(
              JSON.stringify({
                commands: sent,
                media: brandMediaCalls.source.end(),
                rows,
              }).replace(/recorded_brand_\d+_\d+\./g, '<recorded database>.'),
            ) as unknown;
          },
        },
      },
    });
    connection = started.connection;
    const { replay } = started;

    beforeAll(() => {
      pinUpsertIds(connection());
    });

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

    it.each(WRITES.map((step) => [step[0], step[1], step[2] ?? 'hq'] as Step))(
      '%s',
      async (name, req, who) => {
        asWho(who);
        await play(name, req);
      },
    );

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
      const db = connection().db;
      if (!db) throw new Error('no database');
      await db.collection('countries').rename('countries_src');
      await createFailingView(connection(), 'countries_src', 'countries');
      try {
        asWho('hq');
        await play(
          '229-countries-registry-store-failure',
          send('PUT', `/brand/${clean}/countries`, { countries: ['TH'] }),
        );
      } finally {
        await db.collection('countries').drop();
        await db.collection('countries_src').rename('countries');
      }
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

      const marker = () => connection().collection('policy_integrity_states');
      const integrity = () => started.nestApp().get(CategoryIntegrityService);

      beforeAll(async () => {
        // The production readiness check inventories these exact indexes.
        for (const name of [
          'Category',
          'Offer',
          'Policy',
          'PolicyCategorySource',
          'PolicyIntegrityState',
          'PolicyLifecycleCommand',
          'PolicyMediaWriteCommand',
          'PolicyMediaCleanup',
          'PolicyMediaAssetRegistry',
        ]) {
          const model = connection().model(name);
          await model.createCollection();
          await model.createIndexes();
        }
      });

      async function enableIntegrity() {
        await marker().insertOne({
          _id: A.absent,
          key: CATEGORY_INTEGRITY_STATE_KEY,
          status: 'ready',
          migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
          write_epoch: 0,
        });
        await integrity().assertReady(true);
      }

      afterEach(async () => {
        await marker().deleteOne({ _id: A.absent });
      });

      async function playCountries(name: string, req: RecordedRequest) {
        recordCountryCommands = true;
        try {
          await play(name, req);
        } finally {
          await commands.end();
          recordCountryCommands = false;
        }
      }

      it('235-countries-enforced-commits-from-missing-list', async () => {
        await enableIntegrity();
        await playCountries(
          '235-countries-enforced-commits-from-missing-list',
          setCountries(clean, ['TH', 'VN']),
        );
        expect(await marker().findOne({ _id: A.absent })).toMatchObject({
          write_epoch: 1,
        });
      });

      it('236-countries-enforced-rolls-back-both-writes', async () => {
        await enableIntegrity();
        const service = integrity();
        const run = service.withIntegrityMutation.bind(service);
        const failing = jest
          .spyOn(service, 'withIntegrityMutation')
          .mockImplementationOnce((write) =>
            run(async (session) => {
              await write(session);
              throw new Error('recorded failure after the brand write');
            }),
          );
        try {
          await playCountries(
            '236-countries-enforced-rolls-back-both-writes',
            setCountries(alpha, ['TH', 'VN']),
          );
          expect(failing).toHaveBeenCalledTimes(1);
          expect(await marker().findOne({ _id: A.absent })).toMatchObject({
            write_epoch: 0,
          });
        } finally {
          failing.mockRestore();
        }
      });

      async function playCountryRace(
        name: string,
        id: string,
        enforced: boolean,
        rival: () => Promise<unknown>,
      ) {
        if (enforced) await enableIntegrity();
        const service = integrity();
        const write = service.withNormalWrite.bind(service);
        // Let the rival commit after the request reads and before it writes.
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
        return started
          .nestApp()
          .get(BrandCountriesService)
          .setCountries(id, countries, HQ_ACCESS, {
            id: 'recorded-rival',
            label: 'Recorded rival',
          });
      }

      it.each([
        ['237-countries-enforced-rival-wins', true, ['TH', 'MY']],
        ['238-countries-legacy-same-list-retry', false, ['TH', 'VN']],
      ] as const)('%s', async (name, enforced, rivalCountries) => {
        await playCountryRace(name, alpha, enforced, () =>
          rivalSave(alpha, rivalCountries),
        );
        if (enforced) {
          expect(await marker().findOne({ _id: A.absent })).toMatchObject({
            write_epoch: 1,
          });
        }
      });

      it('239-countries-enforced-rival-fills-missing-list', async () => {
        // The rival saves MY, but its event must also name the VN program.
        await connection()
          .collection('offers')
          .insertOne({
            _id: new Types.ObjectId('646400000000000000000239'),
            offer_id: 6464239,
            brand_id: B.clean,
            countries_iso: ['VN'],
          });
        await playCountryRace(
          '239-countries-enforced-rival-fills-missing-list',
          clean,
          true,
          () => rivalSave(clean, ['MY']),
        );
        expect(await marker().findOne({ _id: A.absent })).toMatchObject({
          write_epoch: 1,
        });
      });

      it('240-countries-exact-list-write-keeps-decoy', async () => {
        // Alpha already has the same list and was inserted before Middle.
        await connection()
          .collection('brands')
          .updateOne({ _id: B.middle }, { $set: { countries: ['TH'] } });
        await playCountries(
          '240-countries-exact-list-write-keeps-decoy',
          setCountries(middle, ['TH', 'VN']),
        );
      });

      it.each([
        [
          '241-countries-rival-sets-missing-list-to-null',
          B.clean,
          { $set: { countries: null } },
        ],
        [
          '242-countries-rival-removes-existing-list',
          B.alpha,
          { $unset: { countries: '' } },
        ],
      ] as const)('%s', async (name, _id, update) => {
        await playCountryRace(name, hex(_id), true, () =>
          connection().collection('brands').updateOne({ _id }, update),
        );
      });
    });

    describe('brand create and media writes (#6464 Part 5)', () => {
      // Every write here runs in the enforced world (the ready v2 marker),
      // except step 246, which takes the marker away first. The media write
      // checks readiness through a cache the frozen clock never expires, so
      // each step refreshes it after the marker is stored.
      const marker = () => connection().collection('policy_integrity_states');
      const integrity = () => started.nestApp().get(CategoryIntegrityService);
      type ModelMethod = (...args: unknown[]) => unknown;
      const brandModel = () =>
        connection().model('Brand') as unknown as Record<string, ModelMethod>;
      const uuids = pinnedUuids();
      const savedEnv = new Map<string, string | undefined>();
      const RIVAL = new Types.ObjectId('646400000000000000000505');

      beforeAll(async () => {
        // The production readiness check inventories these exact indexes.
        for (const name of [
          'Category',
          'Offer',
          'Policy',
          'PolicyCategorySource',
          'PolicyIntegrityState',
          'PolicyLifecycleCommand',
          'PolicyMediaWriteCommand',
          'PolicyMediaCleanup',
          'PolicyMediaAssetRegistry',
        ]) {
          const model = connection().model(name);
          await model.createCollection();
          await model.createIndexes();
        }
        uuids.install();
        // The brand presentation trusts only the configured media origin.
        for (const [key, value] of [
          ['R2_PUBLIC_BASE_URL', BRAND_MEDIA_ORIGIN],
          ['R2_TRUSTED_EXTRA_ORIGINS', undefined],
        ] as const) {
          savedEnv.set(key, process.env[key]);
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      });

      afterAll(() => {
        uuids.restore();
        for (const [key, value] of savedEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      });

      beforeEach(async () => {
        for (const name of [
          'policy_media_write_commands',
          'policy_media_asset_registry',
          'policy_media_cleanup',
        ]) {
          await connection().collection(name).deleteMany({});
        }
        await marker().insertOne({
          _id: A.absent,
          key: CATEGORY_INTEGRITY_STATE_KEY,
          status: 'ready',
          migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
          write_epoch: 0,
        });
        await integrity().assertReady(true);
      });

      afterEach(async () => {
        await marker().deleteOne({ _id: A.absent });
      });

      async function playMedia(name: string, req: RecordedRequest) {
        recordMediaWrite = true;
        try {
          uuids.reset();
          await play(name, req);
        } finally {
          mediaCommands.end();
          recordMediaWrite = false;
        }
      }

      /** Runs `install`'s spies for one step and takes them away after. */
      async function withSpies(
        install: () => Array<{ mockRestore(): void }>,
        go: () => Promise<void>,
      ) {
        const spies = install();
        try {
          await go();
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      }

      /** A brand that takes `slug` first, through the same connection. */
      const rivalBrand = (slug: string) => () =>
        connection().collection('brands').insertOne({
          _id: RIVAL,
          brand_name: 'Rival Shop',
          brand_slug: slug,
          default_country: 'Thailand',
          is_global: false,
          disabled: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        });

      /** The next `Brand.create` runs `before` first (after the slug check). */
      const beforeBrandCreate = (before: () => Promise<unknown>) => () => {
        const model = brandModel();
        const original = model.create.bind(model);
        return [
          jest
            .spyOn(model, 'create')
            .mockImplementationOnce(async (...args: unknown[]) => {
              await before();
              return original(...args);
            }),
        ];
      };

      /**
       * The next brand slug check sends its read and answers "free" whatever
       * it found: a check that misses a brand stored before the transaction,
       * so the insert itself meets the unique index.
       */
      const slugCheckMisses = () => {
        const port = started.nestApp().get(BrandReadPort);
        const original = port.isBrandSlugTaken.bind(port);
        return [
          jest
            .spyOn(port, 'isBrandSlugTaken')
            .mockImplementationOnce(async (...args) => {
              await original(...args);
              return false;
            }),
        ];
      };

      /** The next `Brand.create` writes, then fails inside its transaction. */
      const failAfterBrandCreate = () => {
        const model = brandModel();
        const original = model.create.bind(model);
        return [
          jest
            .spyOn(model, 'create')
            .mockImplementationOnce(async (...args: unknown[]) => {
              await original(...args);
              throw new Error('recorded failure after the brand write');
            }),
        ];
      };

      /**
       * The next `Brand.findByIdAndUpdate` keeps its query; its send runs
       * `before` first, or fails after the write (`failAfter`).
       */
      const aroundBrandUpdate =
        (options: { before?: () => Promise<unknown>; failAfter?: boolean }) =>
        () => {
          const model = brandModel();
          const original = model.findByIdAndUpdate.bind(model);
          return [
            jest
              .spyOn(model, 'findByIdAndUpdate')
              .mockImplementationOnce((...args: unknown[]) => {
                const query = original(...args) as {
                  exec: () => Promise<unknown>;
                };
                const exec = query.exec.bind(query);
                query.exec = async () => {
                  if (options.before) await options.before();
                  const answer = await exec();
                  if (options.failAfter) {
                    throw new Error('recorded failure after the brand write');
                  }
                  return answer;
                };
                return query;
              }),
          ];
        };

      /**
       * The media write's commit transaction commits, and its answer is
       * lost on the way back (the commit's run throws after it resolved),
       * so the write reads its command and then the committed owner.
       */
      const loseCommitAnswer = () => {
        const service = started
          .nestApp()
          .get(PolicyMediaWriteService) as unknown as {
          commands: PolicyMediaWritePort;
          transactions: TransactionPort;
        };
        let committed = false;
        let lost = false;
        const markCommitted = service.commands.markCommitted.bind(
          service.commands,
        );
        const run = service.transactions.run.bind(service.transactions);
        return [
          jest
            .spyOn(service.commands, 'markCommitted')
            .mockImplementation(async (...args) => {
              const marked = await markCommitted(...args);
              committed = Boolean(marked);
              return marked;
            }),
          jest
            .spyOn(service.transactions, 'run')
            .mockImplementation(async (fn) => {
              committed = false;
              const answer = await run(fn);
              if (committed && !lost) {
                lost = true;
                throw new Error('recorded lost answer after the commit');
              }
              return answer;
            }),
        ];
      };

      const createForm = (
        fields: Record<string, string>,
        files: string[],
      ): RecordedRequest =>
        brandMediaForm(
          '/brand',
          fields,
          files.map((field) => ({ field, name: `${field}.png` })),
        );

      const mediaForm = (files: string[], key?: string): RecordedRequest =>
        brandMediaForm(
          `/brand/${mediaId}/media`,
          {},
          files.map((field) => ({ field, name: `${field}.png` })),
          key ? { 'idempotency-key': key } : {},
        );

      it('243-create-enforced-commits-in-the-transaction', async () => {
        await playMedia(
          '243-create-enforced-commits-in-the-transaction',
          send('POST', '/brand', {
            brand_name: 'Enforced Create',
            shop_slug: 'enforced-shop',
            default_country: 'Thailand',
          }),
        );
      });

      it('244-create-enforced-rolls-back-after-the-brand-write', async () => {
        await withSpies(failAfterBrandCreate, () =>
          playMedia(
            '244-create-enforced-rolls-back-after-the-brand-write',
            send('POST', '/brand', { brand_name: 'Rolled Back' }),
          ),
        );
      });

      it('245-create-enforced-slug-race-retries-into-the-slug-check', async () => {
        await withSpies(beforeBrandCreate(rivalBrand('race-shop')), () =>
          playMedia(
            '245-create-enforced-slug-race-retries-into-the-slug-check',
            send('POST', '/brand', { brand_name: 'Race Shop' }),
          ),
        );
      });

      it('246-create-legacy-duplicate-slug-race', async () => {
        await marker().deleteOne({ _id: A.absent });
        await withSpies(beforeBrandCreate(rivalBrand('legacy-race')), () =>
          playMedia(
            '246-create-legacy-duplicate-slug-race',
            send('POST', '/brand', { brand_name: 'Legacy Race' }),
          ),
        );
      });

      it('247-create-with-three-files-commits', async () => {
        await playMedia(
          '247-create-with-three-files-commits',
          createForm(
            {
              brand_name: 'Media Create',
              shop_slug: 'media-create-shop',
              default_country: 'Thailand',
            },
            ['logo', 'logo_circle', 'banner'],
          ),
        );
      });

      it('248-create-with-logo-rolls-back-after-the-brand-write', async () => {
        await withSpies(failAfterBrandCreate, () =>
          playMedia(
            '248-create-with-logo-rolls-back-after-the-brand-write',
            createForm({ brand_name: 'Media Rolled Back' }, ['logo']),
          ),
        );
      });

      it('249-create-with-logo-slug-race-retries-into-the-slug-check', async () => {
        await withSpies(beforeBrandCreate(rivalBrand('media-race')), () =>
          playMedia(
            '249-create-with-logo-slug-race-retries-into-the-slug-check',
            createForm({ brand_name: 'Media Race' }, ['logo']),
          ),
        );
      });

      it('250-create-with-logo-lost-commit-answer-reads-the-brand', async () => {
        await withSpies(loseCommitAnswer, () =>
          playMedia(
            '250-create-with-logo-lost-commit-answer-reads-the-brand',
            createForm({ brand_name: 'Media Lost Answer' }, ['logo']),
          ),
        );
      });

      it('251-media-three-files-commits', async () => {
        await playMedia(
          '251-media-three-files-commits',
          mediaForm(['logo', 'logo_circle', 'banner'], 'recorded-media-251'),
        );
      });

      it('252-media-committed-key-replays-the-brand', async () => {
        // The first save, not recorded; the step is the retry of it.
        const first = mediaForm(['logo'], 'recorded-media-252');
        const sent = await request(started.server())
          .post(first.path)
          .set(first.headers!)
          .send(first.body as string);
        expect(sent.status).toBe(201);
        await playMedia('252-media-committed-key-replays-the-brand', first);
      });

      it('253-media-logo-rolls-back-after-the-brand-write', async () => {
        await withSpies(aroundBrandUpdate({ failAfter: true }), () =>
          playMedia(
            '253-media-logo-rolls-back-after-the-brand-write',
            mediaForm(['logo']),
          ),
        );
      });

      it('254-media-brand-deleted-before-the-commit', async () => {
        await withSpies(
          aroundBrandUpdate({
            before: () =>
              connection().collection('brands').deleteOne({ _id: B.media }),
          }),
          () =>
            playMedia(
              '254-media-brand-deleted-before-the-commit',
              mediaForm(['logo']),
            ),
        );
      });

      it('255-create-enforced-duplicate-key-when-the-check-misses', async () => {
        await rivalBrand('missed-shop')();
        await withSpies(slugCheckMisses, () =>
          playMedia(
            '255-create-enforced-duplicate-key-when-the-check-misses',
            send('POST', '/brand', { brand_name: 'Missed Shop' }),
          ),
        );
      });

      it('256-create-with-logo-duplicate-key-when-the-check-misses', async () => {
        await rivalBrand('missed-media')();
        await withSpies(slugCheckMisses, () =>
          playMedia(
            '256-create-with-logo-duplicate-key-when-the-check-misses',
            createForm({ brand_name: 'Missed Media' }, ['logo']),
          ),
        );
      });
    });
  },
);
