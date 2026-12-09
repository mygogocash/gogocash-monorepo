import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  BadRequestException,
  Module,
  UnauthorizedException,
  ValidationPipe,
  type ExecutionContext,
} from '@nestjs/common';
import { MongooseModule, getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';
import { LegalDocumentService } from 'src/legal-documents/legal-document.service';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  bootProgress,
  RECORDED_BOOT_BUDGET_MS,
  RECORDED_BOOT_HOOK_TIMEOUT_MS,
  RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
  settledWithin,
  tearDownRecordedApp,
  withBootBudget,
} from 'src/test-support/recorded-boot';
import {
  callLog,
  recordedResponses,
  type BootHandles,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';

import { CatalogModule } from './catalog.module';
import { CommerceService } from './commerce.service';
import {
  COMMERCE_PAYMENT_PROVIDER,
  type CommercePaymentProvider,
  type CommerceWebhookEvent,
} from './providers/commerce-payment.provider';
import { catalogCommands } from './testing/recorded-catalog-commands';
import {
  CHECKOUT_URL,
  COLLECTION,
  IDS,
  ITEM,
  SESSION,
  SKU,
  reseedCatalog,
} from './testing/recorded-catalog-rows';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';
import { MemberGuardAccountsModule } from 'src/auth/member-guard-accounts.module';

// Keep order number formatting and vary the synthetic suffix across checkouts.
jest.mock('node:crypto', () => {
  const crypto =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...crypto,
    randomInt: (max: number) =>
      max === 36 ** 6 ? ++orderSuffix : crypto.randomInt(max),
  };
});

let orderSuffix = 0;
const URI = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = URI ? describe : describe.skip;
const DIR = path.join(__dirname, 'testing/recorded/catalog');
// Reservations have an expiry. Keep the fixture clock ahead of the server's.
const NOW = new Date('2099-04-05T04:00:00.000Z');
const member = IDS.member.toHexString();
const otherMember = IDS.otherMember.toHexString();
const ACTOR = { sub: 'catalog-recorder', username: 'Catalog Recorder' };
const checkouts = callLog();
const webhooks = callLog();
const uploads = callLog();

@Module({
  providers: [
    {
      provide: StoredMediaService,
      useValue: {
        async upload(file: Express.Multer.File, folder: string) {
          uploads.record(folder, file.mimetype, file.originalname, file.size);
          return 'https://media.example.invalid/recorded.webp';
        },
      },
    },
  ],
  exports: [StoredMediaService],
})
class RecordedMediaModule {}

const paymentProvider: CommercePaymentProvider = {
  async createCheckoutSession(input) {
    checkouts.record(input);
    return {
      provider: 'stripe',
      providerSessionId: SESSION,
      checkoutUrl: CHECKOUT_URL,
    };
  },
  async parseWebhook(payload, signature) {
    webhooks.record({
      rawBody: Buffer.isBuffer(payload),
      hasSignature: Boolean(signature),
    });
    if (!Buffer.isBuffer(payload) || signature !== 'catalog-recording') {
      throw new BadRequestException('Invalid webhook signature');
    }
    return JSON.parse(payload.toString('utf8')) as CommerceWebhookEvent;
  },
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const send = (
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method,
  path,
  ...(body === undefined ? {} : { body }),
  ...(headers && { headers }),
});
const orderPath = `/admin/commerce/orders/${IDS.order}/status`;
const memberCart = '/commerce/cart/items';
const checkoutPath = '/commerce/checkout/session';
const webhookPath = '/commerce/payments/stripe/webhook';
const cartItem = {
  product_id: IDS.product.toHexString(),
  variant_sku: SKU,
  quantity: 1,
};
const event = {
  id: 'recorded-payment-complete',
  type: 'checkout.session.completed',
  providerSessionId: SESSION,
};
const signed = { 'stripe-signature': 'catalog-recording' };
const banner = {
  title: 'New tea banner',
  image_url: 'https://media.example.invalid/new.webp',
  placement: 'home_hero',
  status: 'published',
};
const product = {
  title: 'New tea',
  slug: 'new-tea',
  brand_id: IDS.brand.toHexString(),
  shop_slug: 'alpha-shop',
  default_sku: 'NEW-TEA',
  price_amount: 100,
  currency: 'THB',
  inventory_quantity: 7,
  status: 'published',
};
const boundary = 'catalog-recording-boundary';
const multipart = [
  `--${boundary}`,
  'Content-Disposition: form-data; name="folder"',
  '',
  'product',
  `--${boundary}`,
  'Content-Disposition: form-data; name="file"; filename="tea.webp"',
  'Content-Type: image/webp',
  '',
  'RIFF$\x00\x00\x00WEBPVP8 recorded picture',
  `--${boundary}--`,
  '',
].join('\r\n');

type Actor = 'hq' | 'th' | 'viewer' | 'anonymous' | 'terms-required';
type Step = [
  name: string,
  req: RecordedRequest,
  status: number,
  seed?: Parameters<typeof reseedCatalog>[1],
  actor?: Actor,
];
const STEPS: Step[] = [
  [
    '01-home-published-in-schedule',
    get('/catalog/home?locale=th&limit=1'),
    200,
  ],
  ['02-shops-sort-with-disabled-decoy', get('/catalog/shops?limit=1'), 200],
  [
    '03-products-shop-and-search',
    get('/catalog/products?shop_slug=alpha-shop&search=tea'),
    200,
  ],
  ['04-product-by-slug', get('/catalog/products/Tea-Box'), 200],
  ['05-product-outside-schedule', get('/catalog/products/unreleased-tea'), 404],
  [
    '06-admin-banners-sort',
    get('/admin/catalog/banners?placement=home_hero&limit=2'),
    200,
  ],
  [
    '07-shop-slug-taken',
    get('/admin/catalog/shops/slug-check?slug=Alpha%20Shop'),
    200,
  ],
  [
    '08-shop-slug-excludes-own-brand',
    get(
      `/admin/catalog/shops/slug-check?slug=alpha-shop&brand_id=${IDS.brand}`,
    ),
    200,
  ],
  ['09-create-banner', send('POST', '/admin/catalog/banners', banner), 201],
  [
    '10-update-banner',
    send('PUT', `/admin/catalog/banners/${IDS.banner}`, { priority: 25 }),
    200,
  ],
  [
    '11-archive-banner',
    send('DELETE', `/admin/catalog/banners/${IDS.banner}`),
    200,
  ],
  [
    '12-banner-schedule-refused',
    send('POST', '/admin/catalog/banners', {
      ...banner,
      starts_at: '2099-04-07T05:00:00Z',
      ends_at: '2099-04-06T05:00:00Z',
    }),
    400,
  ],
  [
    '13-country-team-cannot-edit-banner',
    send('PUT', `/admin/catalog/banners/${IDS.banner}`, { priority: 25 }),
    403,
    'empty',
    'th',
  ],
  [
    '14-admin-brands-country-scope',
    get('/admin/catalog/brands'),
    200,
    'empty',
    'th',
  ],
  ['15-admin-shops', get('/admin/catalog/shops'), 200],
  [
    '16-update-shop-and-activity',
    send('PUT', `/admin/catalog/shops/${IDS.brand}`, {
      shop_slug: 'new-tea-shop',
      shop_visible: false,
    }),
    200,
  ],
  [
    '17-update-shop-duplicate-slug',
    send('PUT', `/admin/catalog/shops/${IDS.brand}`, {
      shop_slug: 'zulu-shop',
    }),
    409,
  ],
  [
    '18-admin-products-country-scope',
    get('/admin/catalog/products?search=tea'),
    200,
    'empty',
    'th',
  ],
  [
    '19-create-product-and-activity',
    send('POST', '/admin/catalog/products', product),
    201,
  ],
  [
    '20-create-product-duplicate-slug',
    send('POST', '/admin/catalog/products', { ...product, slug: 'tea-box' }),
    409,
  ],
  [
    '21-update-product-at-expected-version',
    send('PUT', `/admin/catalog/products/${IDS.product}`, {
      title: 'Updated tea',
      expected_updated_at: '2099-04-04T04:00:00.000Z',
    }),
    200,
  ],
  [
    '22-update-product-stale-version',
    send('PUT', `/admin/catalog/products/${IDS.product}`, {
      title: 'Stale tea',
      expected_updated_at: '2099-04-03T04:00:00.000Z',
    }),
    409,
  ],
  [
    '23-archive-product',
    send('DELETE', `/admin/catalog/products/${IDS.product}`),
    200,
  ],
  [
    '24-viewer-cannot-archive-product',
    send('DELETE', `/admin/catalog/products/${IDS.product}`),
    403,
    'empty',
    'viewer',
  ],
  [
    '25-media-upload-reaches-store',
    send('POST', '/admin/catalog/media/uploads', multipart, {
      'content-type': `multipart/form-data; boundary=${boundary}`,
    }),
    201,
  ],
  ['26-media-missing-file', send('POST', '/admin/catalog/media/uploads'), 400],
  ['27-cart-created-on-read', get('/commerce/cart'), 200],
  ['28-cart-return-existing', get('/commerce/cart'), 200, 'cart'],
  [
    '29-cart-put-replaces-quantity',
    send('PUT', memberCart, cartItem),
    200,
    'cart',
  ],
  ['30-cart-post-creates-and-adds', send('POST', memberCart, cartItem), 201],
  [
    '31-cart-post-rejects-unavailable-stock',
    send('POST', memberCart, { ...cartItem, quantity: 4 }),
    400,
  ],
  [
    '32-cart-delete-item',
    send('DELETE', `${memberCart}/${IDS.product}/${SKU}`),
    200,
    'cart',
  ],
  [
    '33-checkout-requires-idempotency-key',
    send('POST', checkoutPath, {}),
    400,
    'cart',
  ],
  [
    '34-checkout-creates-attempt-and-reservation',
    send(
      'POST',
      checkoutPath,
      { idempotency_key: 'body-decoy' },
      { 'idempotency-key': 'first-checkout' },
    ),
    201,
    'cart',
  ],
  [
    '35-checkout-reuses-idempotency-key',
    send('POST', checkoutPath, { idempotency_key: 'original-checkout' }),
    201,
    'pending',
  ],
  [
    '36-checkout-reuses-pending-order',
    send('POST', checkoutPath, { idempotency_key: 'another-checkout' }),
    201,
    'pending',
  ],
  [
    '37-member-orders-exclude-other-member-and-admin-note',
    get('/commerce/orders'),
    200,
    'paid',
  ],
  [
    '38-member-orders-require-identity',
    get('/commerce/orders'),
    401,
    'paid',
    'anonymous',
  ],
  [
    '39-member-orders-require-current-terms',
    get('/commerce/orders'),
    428,
    'paid',
    'terms-required',
  ],
  [
    '40-admin-orders-country-scope-and-display-name',
    get('/admin/commerce/orders?status=paid&limit=2'),
    200,
    'paid',
    'th',
  ],
  [
    '41-order-status-and-activity-commit',
    send('PUT', orderPath, {
      status: 'processing',
      admin_note: 'Pack this order',
    }),
    200,
    'paid',
  ],
  [
    '42-order-status-outside-country',
    send('PUT', `/admin/commerce/orders/${IDS.otherOrder}/status`, {
      status: 'processing',
    }),
    403,
    'paid',
    'th',
  ],
  [
    '43-order-status-rollback-after-activity',
    send('PUT', orderPath, {
      status: 'processing',
      admin_note: 'Roll back this change',
    }),
    500,
    'paid',
  ],
  [
    '44-order-refund-restores-stock',
    send('PUT', orderPath, { status: 'refunded' }),
    200,
    'paid',
  ],
  [
    '45-webhook-completes-payment',
    send('POST', webhookPath, event, signed),
    201,
    'pending',
  ],
  [
    '46-webhook-replayed-event',
    send('POST', webhookPath, event, signed),
    201,
    'pending',
  ],
  [
    '47-webhook-expires-payment',
    send(
      'POST',
      webhookPath,
      { ...event, id: 'recorded-expiry', type: 'checkout.session.expired' },
      signed,
    ),
    201,
    'pending',
  ],
  [
    '48-webhook-unknown-session',
    send(
      'POST',
      webhookPath,
      { ...event, providerSessionId: 'unknown-checkout' },
      signed,
    ),
    201,
    'pending',
  ],
  [
    '49-webhook-refused-at-provider-boundary',
    send('POST', webhookPath, event),
    400,
    'pending',
  ],
  [
    '50-country-approver-updates-in-market-shop',
    send('PUT', `/admin/catalog/shops/${IDS.brand}`, { shop_visible: false }),
    200,
    'empty',
    'th',
  ],
  [
    '51-country-approver-refused-out-of-market-shop',
    send('PUT', `/admin/catalog/shops/${IDS.otherBrand}`, {
      shop_visible: false,
    }),
    403,
    'empty',
    'th',
  ],
  [
    '52-country-approver-refused-out-of-market-product',
    send('PUT', `/admin/catalog/products/${IDS.otherProduct}`, {
      title: 'Updated tea tin',
    }),
    403,
    'empty',
    'th',
  ],
  [
    '53-checkout-releases-first-hold-when-second-line-fails',
    send('POST', checkoutPath, { idempotency_key: 'two-line-checkout' }),
    400,
    'partial-stock-cart',
  ],
  [
    '54-head-office-products-by-shop-slug',
    get('/admin/catalog/products?shop_slug=Zulu%20Shop'),
    200,
  ],
  [
    '55-head-office-orders-across-markets',
    get('/admin/commerce/orders?status=paid'),
    200,
    'paid',
  ],
  ['56-published-shops-search', get('/catalog/shops?search=zulu'), 200],
  [
    '57-head-office-brands-search',
    get('/admin/catalog/brands?search=alpha'),
    200,
  ],
  ['58-product-by-slug-with-separator', get('/catalog/products/Tea_Box'), 200],
  // #6464 Part K11r: stock settles on a variant whose SKU is also the
  // product's default SKU, so the default bucket must stay as it is.
  [
    '59-order-refund-restores-variant-stock',
    send('PUT', orderPath, { status: 'refunded' }),
    200,
    'paid-variant',
  ],
  [
    '60-webhook-completes-variant-payment',
    send('POST', webhookPath, event, signed),
    201,
    'pending-variant',
  ],
  [
    '61-webhook-expires-variant-payment',
    send(
      'POST',
      webhookPath,
      { ...event, id: 'recorded-expiry', type: 'checkout.session.expired' },
      signed,
    ),
    201,
    'pending-variant',
  ],
];
// Product stock after each variant step: the default bucket, then the variant.
const VARIANT_STOCK: Record<string, [number, number, number, number]> = {
  '59-order-refund-restores-variant-stock': [3, 0, 5, 0],
  '60-webhook-completes-variant-payment': [3, 0, 1, 0],
  '61-webhook-expires-variant-payment': [3, 0, 3, 0],
};

describeMongo(
  'catalog HTTP responses before their data access moves (#6464 Part K0)',
  () => {
    const handles: BootHandles = {};
    const connection = () => handles.connection!;
    const server = () => handles.app!.getHttpServer();
    const rows = (key: keyof typeof COLLECTION) =>
      connection().collection(COLLECTION[key]);
    let booting: Promise<void>;
    let booted = false;
    let actor: Actor;
    let unordered = false;
    const commands = catalogCommands(connection, () => unordered);
    const replay = recordedResponses(server, DIR, {
      effects: {
        stopCommands: commands.stop,
        ...Object.fromEntries(
          Object.entries(COLLECTION)
            .filter(([key]) => key !== 'users' && key !== 'offers')
            .map(([key, collection]) => [
              key,
              changedRowsIn(connection, collection),
            ]),
        ),
        checkouts: checkouts.source,
        webhooks: webhooks.source,
        uploads: uploads.source,
        commands: commands.commands,
      },
    });

    beforeAll(async () => {
      const progress = bootProgress();
      const uri = localMongoDatabaseUri(
        URI!,
        `recorded_catalog_${process.pid}_${Date.now()}`,
      );
      const builder = Test.createTestingModule({
        imports: [
          MongooseModule.forRoot(uri, {
            monitorCommands: true,
            retryAttempts: 0,
            onConnectionCreate: (created) => {
              handles.connection = created;
              progress.enter('connect');
            },
            connectionFactory: (connected) => {
              progress.enter('module');
              return connected;
            },
          }),
          LegalDocumentModule,
          AdminGuardAccountsModule,
          MemberGuardAccountsModule,
          CatalogModule,
        ],
      });
      builder.overrideModule(MediaModule).useModule(RecordedMediaModule);
      builder
        .overrideProvider(COMMERCE_PAYMENT_PROVIDER)
        .useValue(paymentProvider);
      builder.overrideProvider(LegalDocumentService).useValue({
        acceptanceStatus: async () => ({
          required: actor === 'terms-required',
          current: null,
        }),
      });
      builder.overrideGuard(AuthAdminGuard).useValue({
        canActivate(context: ExecutionContext) {
          context.switchToHttp().getRequest().user = {
            ...ACTOR,
            role: actor === 'viewer' ? 'viewer' : 'superadmin',
            scope:
              actor === 'th'
                ? { kind: 'country', countryCodes: ['TH'] }
                : { kind: 'hq' },
          };
          return true;
        },
      });
      builder.overrideGuard(FirebaseAuthGuard).useValue({
        canActivate(context: ExecutionContext) {
          if (actor === 'anonymous') throw new UnauthorizedException();
          const req = context.switchToHttp().getRequest<{
            user: { sub: string };
            headers: Record<string, string>;
          }>();
          req.user = {
            sub:
              req.headers['x-recorded-member'] === 'other'
                ? otherMember
                : member,
          };
          return true;
        },
      });

      booting = (async () => {
        const testingModule = await builder.compile();
        const app = testingModule.createNestApplication({
          logger: false,
          rawBody: true,
        });
        handles.app = app;
        app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
        app.useGlobalFilters(new SanitisedExceptionFilter());
        progress.enter('init');
        await app.init();
        handles.connection = app.get<Connection>(getConnectionToken());
        progress.enter('indexes');
        await Promise.all(
          Object.values(connection().models).map((model) => model.init()),
        );
        booted = true;
      })();
      await withBootBudget(booting, RECORDED_BOOT_BUDGET_MS, progress);
    }, RECORDED_BOOT_HOOK_TIMEOUT_MS);

    const objectId = Types.ObjectId as unknown as {
      PROCESS_UNIQUE: Uint8Array;
      index: number;
    };
    const originalUnique = objectId.PROCESS_UNIQUE;
    const originalIndex = objectId.index;
    const originalCheckoutOrigin = process.env.CUSTOMER_APP_URL;
    beforeEach(() => {
      // Freeze Date only, so Nest and the driver still run their real timers.
      jest.useFakeTimers({
        now: NOW,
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
      // The per-step seed makes a focused replay identical to a full replay.
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 6, 4, 0]);
      objectId.index = 0;
      process.env.CUSTOMER_APP_URL = 'https://store.example.invalid';
      actor = 'hq';
      unordered = false;
      orderSuffix = 0;
    });
    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
      objectId.PROCESS_UNIQUE = originalUnique;
      objectId.index = originalIndex;
      if (originalCheckoutOrigin === undefined)
        delete process.env.CUSTOMER_APP_URL;
      else process.env.CUSTOMER_APP_URL = originalCheckoutOrigin;
    });
    afterAll(
      () =>
        tearDownRecordedApp({
          booting,
          handles,
          booted,
          restore: () => {},
          unreplayed: replay.unreplayed,
          dir: DIR,
        }),
      RECORDED_TEARDOWN_HOOK_TIMEOUT_MS,
    );

    for (const [name, req, expectedStatus, seed, who] of STEPS) {
      it(name, async () => {
        actor = who ?? 'hq';
        unordered =
          name === '01-home-published-in-schedule' ||
          name === '34-checkout-creates-attempt-and-reservation';
        await reseedCatalog(connection(), seed);
        if (name === '43-order-status-rollback-after-activity') {
          const activity = handles.app!.get(AdminActivityService);
          const append = activity.appendRequired.bind(activity);
          jest
            .spyOn(activity, 'appendRequired')
            .mockImplementation(async (...args) => {
              await append(...args);
              throw new Error('Recording failure after the activity insert');
            });
        }
        if (name === '46-webhook-replayed-event') {
          await request(server())
            .post(webhookPath)
            .set(signed)
            .send(event)
            .expect(201, { received: true });
          jest.setSystemTime(NOW.getTime() + 60_000);
        }
        await replay(name, req);
        const recording = JSON.parse(
          readFileSync(path.join(DIR, `${name}.json`), 'utf8'),
        ) as { response: { status: number } };
        expect(recording.response.status).toBe(expectedStatus);
        if (name === '43-order-status-rollback-after-activity') {
          expect(
            await rows('orders').findOne({ _id: IDS.order }),
          ).toMatchObject({
            status: 'paid',
            history: [],
            admin_note: 'Internal fixture note',
          });
          expect(await rows('activity').countDocuments()).toBe(0);
        }
        if (name === '46-webhook-replayed-event') {
          expect(
            await rows('attempts').findOne({ _id: IDS.attempt }),
          ).toMatchObject({
            status: 'succeeded',
            provider_event_ids: [event.id],
          });
          expect(
            await rows('products').findOne({ _id: IDS.product }),
          ).toMatchObject({
            inventory_quantity: 1,
            reserved_quantity: 0,
          });
        }
        if (name === '53-checkout-releases-first-hold-when-second-line-fails') {
          expect(
            await rows('products').findOne({ _id: IDS.product }),
          ).toMatchObject({ inventory_quantity: 3, reserved_quantity: 0 });
          expect(await rows('reservations').countDocuments()).toBe(0);
          expect(await rows('attempts').countDocuments()).toBe(0);
          // #7317: failed stock hold must cancel the pending_payment order rather
          // than leaving a stray pending order that blocks subsequent checkouts.
          expect(
            await rows('orders').countDocuments({ status: 'pending_payment' }),
          ).toBe(0);
          expect(
            await rows('orders').countDocuments({ status: 'cancelled' }),
          ).toBe(1);
        }
        const variantStock = VARIANT_STOCK[name];
        if (variantStock) {
          const [inventory, reserved, variantInventory, variantReserved] =
            variantStock;
          expect(
            await rows('products').findOne({ _id: IDS.product }),
          ).toMatchObject({
            default_sku: SKU,
            inventory_quantity: inventory,
            reserved_quantity: reserved,
            variants: [
              expect.objectContaining({
                sku: SKU,
                inventory_quantity: variantInventory,
                reserved_quantity: variantReserved,
              }),
            ],
          });
        }
      });
    }

    it.each(['default SKU', 'variant'] as const)(
      'allows one of two concurrent checkouts to reserve the last %s stock',
      async (stock) => {
        await reseedCatalog(connection(), 'cart');
        if (stock === 'variant') {
          await rows('products').updateOne(
            { _id: IDS.product },
            {
              $set: {
                default_sku: 'UNRELATED-SKU',
                variants: [
                  {
                    sku: SKU,
                    active: true,
                    inventory_quantity: 3,
                    reserved_quantity: 0,
                  },
                ],
              },
            },
          );
        }
        await rows('carts').insertOne({
          _id: IDS.otherCart,
          user_id: otherMember,
          status: 'active',
          items: [ITEM],
          subtotal_amount: 240,
          currency: 'THB',
        });

        // Both requests have made an order before either can reserve its stock.
        // The real reservation method and the entire MongoDB update still run.
        const service = handles.app!.get(CommerceService) as unknown as {
          reserveInventory(
            order: Types.ObjectId,
            user: string,
            items: unknown[],
          ): Promise<void>;
        };
        const reserve = service.reserveInventory.bind(service);
        let arrived = 0;
        let releaseBoth!: () => void;
        const bothReady = new Promise<void>((resolve) => {
          releaseBoth = resolve;
        });
        jest
          .spyOn(service, 'reserveInventory')
          .mockImplementation(async (...args) => {
            arrived += 1;
            if (arrived === 2) releaseBoth();
            if (!(await settledWithin(bothReady, 3_000))) {
              throw new Error(
                'Both checkout requests must reach inventory reservation',
              );
            }
            await reserve(...args);
          });

        const providerCheckout = jest.spyOn(
          paymentProvider,
          'createCheckoutSession',
        );
        const responses = await Promise.all([
          request(server())
            .post(checkoutPath)
            .send({ idempotency_key: 'race-first' }),
          request(server())
            .post(checkoutPath)
            .set('x-recorded-member', 'other')
            .send({ idempotency_key: 'race-second' }),
        ]);
        expect(arrived).toBe(2);
        expect(responses.map(({ status }) => status).sort()).toEqual([
          201, 400,
        ]);
        expect(
          responses.find(({ status }) => status === 400)?.body.message,
        ).toBe('Insufficient inventory');
        const stockRow = await rows('products').findOne({ _id: IDS.product });
        expect(stockRow).toMatchObject(
          stock === 'variant'
            ? {
                reserved_quantity: 0,
                variants: [
                  expect.objectContaining({
                    inventory_quantity: 3,
                    reserved_quantity: 2,
                  }),
                ],
              }
            : { inventory_quantity: 3, reserved_quantity: 2 },
        );
        expect(await rows('reservations').find({}).toArray()).toEqual([
          expect.objectContaining({
            order_id: new Types.ObjectId(
              responses.find(({ status }) => status === 201)!.body.order_id,
            ),
            status: 'active',
            quantity: 2,
          }),
        ]);
        expect(await rows('attempts').countDocuments()).toBe(1);
        expect(providerCheckout).toHaveBeenCalledTimes(1);
      },
    );
  },
);
