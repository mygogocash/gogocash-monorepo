import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Types, type Connection } from 'mongoose';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import envConfig from 'src/config/env.config';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { mongoCommandLog } from 'src/test-support/recorded-service-call';

import { TrackingTestOrder } from './schemas/tracking-test-order.schema';
import { TrackingTestOrdersModule } from './tracking-test-orders.module';
import { AdminGuardAccountsModule } from 'src/admin/user-admin/admin-guard-accounts.module';

/**
 * #6767 (the codemod trial's first module): what clients see from the three
 * admin test-order routes, recorded on the code BEFORE its move behind the
 * data-access layer. The real module on a real MongoDB (`npm run test:mongo`;
 * skipped unless QA_LOCAL_MONGO_URI is a loopback URI), a frozen clock and
 * stubbed admin guards. Every step also records the rows it changed in
 * `tracking_test_orders`, the admin activity rows it added and the driver
 * commands it sent. The ObjectId generator is reset so a created row's id can
 * be pinned. All rows are synthetic.
 *
 * Scaffold written by scripts/migration/codemod/stage1-port.mjs; the seed
 * rows, the steps and the store-failure cases were written by hand.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      load: [envConfig],
    }),
    TrackingTestOrdersModule,
  ],
})
class TrackingTestOrdersRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const COLLECTION = 'tracking_test_orders';
const ROUTE = '/admin/tracking-test-orders';

const idOf = (n: number) =>
  new Types.ObjectId(`65a10000000000000000${String(n).padStart(4, '0')}`);
const SEEN_AT = new Date('2026-11-10T03:00:00.000Z');

/**
 * Four stored rows. Two share a test time, so the second sort key decides
 * their order. One has every optional field, one keeps blank text a view
 * leaves out.
 */
const SEED: Array<Record<string, unknown>> = [
  {
    _id: idOf(1),
    tested_at: new Date('2026-11-10T03:00:00.000Z'),
    platform: 'android',
    app_version: '1.0.12 (49)',
    shop_name: 'Synthetic Shop A',
    result: 'waiting',
    recorded_by_id: 'admin-seed',
    recorded_by_label: 'Seeder',
    createdAt: SEEN_AT,
    updatedAt: SEEN_AT,
  },
  {
    _id: idOf(2),
    tested_at: new Date('2026-11-12T03:00:00.000Z'),
    platform: 'ios',
    app_version: '1.0.13',
    device: 'Synthetic Phone 15',
    shop_name: 'Synthetic Shop B',
    offer_id: 42,
    order_number: 'ORD-0002',
    result: 'tracked',
    conversion_id: '123456',
    note: 'seen in the app',
    recorded_by_id: 'admin-seed',
    recorded_by_label: 'Seeder',
    result_updated_at: new Date('2026-11-13T03:00:00.000Z'),
    result_updated_by_id: 'admin-seed',
    result_updated_by_label: 'Seeder',
    createdAt: SEEN_AT,
    updatedAt: SEEN_AT,
  },
  {
    _id: idOf(3),
    tested_at: new Date('2026-11-12T03:00:00.000Z'),
    platform: 'android',
    app_version: '1.0.13',
    shop_name: 'Synthetic Shop C',
    result: 'not_tracked',
    recorded_by_id: 'admin-seed',
    recorded_by_label: 'Seeder',
    createdAt: SEEN_AT,
    updatedAt: SEEN_AT,
  },
  {
    _id: idOf(4),
    tested_at: new Date('2026-11-01T03:00:00.000Z'),
    platform: 'ios',
    app_version: '1.0.11',
    device: '   ',
    shop_name: 'Synthetic Shop D',
    order_number: '',
    result: 'waiting',
    note: '  ',
    recorded_by_id: 'admin-seed',
    recorded_by_label: 'Seeder',
    createdAt: SEEN_AT,
    updatedAt: SEEN_AT,
  },
];

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (body: unknown): RecordedRequest => ({
  method: 'POST',
  path: ROUTE,
  body,
});
const patch = (id: string, body: unknown): RecordedRequest => ({
  method: 'PATCH',
  path: `${ROUTE}/${id}/result`,
  body,
});

const FULL_BODY = {
  tested_at: '2026-11-14T09:15:00.000Z',
  platform: 'ios',
  app_version: '1.0.13 (52)',
  device: ' Synthetic Pixel 9 ',
  shop_name: ' Synthetic Lazada ',
  offer_id: 7,
  order_number: ' 241114XYZ ',
  result: 'waiting',
  conversion_id: '9876543210',
  note: ' first try ',
};
const MINIMAL_BODY = {
  tested_at: '2026-11-15T01:00:00.000Z',
  platform: 'android',
  app_version: '1.0.13',
  shop_name: 'Synthetic Shopee',
};

const STEPS: Array<[string, RecordedRequest]> = [
  ['01-list-default', get(ROUTE)],
  ['02-list-limit-2', get(`${ROUTE}?limit=2`)],
  ['03-list-limit-zero', get(`${ROUTE}?limit=0`)],
  ['04-list-limit-over-max', get(`${ROUTE}?limit=999`)],
  ['05-list-limit-text', get(`${ROUTE}?limit=abc`)],
  ['06-record-full', post(FULL_BODY)],
  ['07-record-minimal', post(MINIMAL_BODY)],
  [
    '08-record-future-date',
    post({ ...MINIMAL_BODY, tested_at: '2026-11-20T00:00:00.000Z' }),
  ],
  [
    '09-record-before-2026',
    post({ ...MINIMAL_BODY, tested_at: '2025-12-31T00:00:00.000Z' }),
  ],
  [
    '10-record-missing-shop',
    post({
      tested_at: MINIMAL_BODY.tested_at,
      platform: 'android',
      app_version: '1.0.13',
    }),
  ],
  ['11-record-blank-shop', post({ ...MINIMAL_BODY, shop_name: '   ' })],
  [
    '12-update-tracked',
    patch(idOf(1).toHexString(), {
      result: 'tracked',
      conversion_id: '555',
      note: ' ok now ',
    }),
  ],
  [
    '13-update-clear-conversion',
    patch(idOf(2).toHexString(), {
      result: 'not_tracked',
      conversion_id: null,
    }),
  ],
  [
    '14-update-keep-conversion',
    patch(idOf(3).toHexString(), { result: 'waiting' }),
  ],
  ['15-update-missing', patch(idOf(9999).toHexString(), { result: 'tracked' })],
  ['16-update-invalid-id', patch('not-an-id', { result: 'tracked' })],
  [
    '17-update-invalid-result',
    patch(idOf(1).toHexString(), { result: 'lost' }),
  ],
  ['18-list-after-writes', get(ROUTE)],
];

/** Steps run while one model method fails, as a database that is down. */
const STORE_FAILURES: Array<
  [string, 'find' | 'create' | 'findOneAndUpdate', RecordedRequest]
> = [
  ['19-list-store-failure', 'find', get(ROUTE)],
  ['20-record-store-failure', 'create', post(MINIMAL_BODY)],
  [
    '21-update-store-failure',
    'findOneAndUpdate',
    patch(idOf(1).toHexString(), { result: 'not_tracked' }),
  ],
];

describeLocalMongo(
  'admin tracking test orders, recorded responses (#6767)',
  () => {
    const connRef = (): Connection => connection();
    const { replay, connection } = useRecordedApp(
      'admin-tracking-test-orders',
      baseMongoUri!,
      {
        modules: [AdminGuardAccountsModule, TrackingTestOrdersRecordedModule],
        guards: [AuthAdminGuard, RolesGuard],
        user: RECORDED_HQ_ADMIN,
        mongo: { monitorCommands: true },
        newRowsIn: ['admin_activity_events'],
        effects: {
          [COLLECTION]: changedRowsIn(connRef, COLLECTION),
          commands: mongoCommandLog(connRef, [COLLECTION]),
        },
      },
    );

    beforeAll(async () => {
      // Every id this process mints is the frozen time, a fixed process part
      // and a counter that starts at zero here.
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 7, 6, 7, 1]);
      objectId.index = 0;
      await connection()
        .collection(COLLECTION)
        .insertMany(SEED.map((row) => ({ ...row })));
    });

    it.each(STEPS)('%s', (name, req) => replay(name, req));

    it.each(STORE_FAILURES)('%s', async (name, method, req) => {
      const model = connection().model(TrackingTestOrder.name);
      const spy = jest.spyOn(model, method).mockImplementation(() => {
        throw new Error('mongo down');
      });
      try {
        await replay(name, req);
      } finally {
        spy.mockRestore();
      }
    });
  },
);
