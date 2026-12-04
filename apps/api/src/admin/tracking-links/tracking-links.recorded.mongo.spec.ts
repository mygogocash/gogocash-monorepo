import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { User } from 'src/user/schemas/user.schema';
import { UserDataModule } from 'src/user/user-data.module';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  RECORDED_HQ_ADMIN,
  useRecordedApp,
  type EffectSource,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { TrackingLinksController } from './tracking-links.controller';
import { TRACKING_LINKS_PORT_PROVIDER } from './tracking-links.mongo.adapter';
import { TrackingLinksService } from './tracking-links.service';

/**
 * #6402 Part 29: what `GET /admin/tracking-links` answers, which driver
 * commands it sends and which access-log row it writes, recorded on the code
 * BEFORE the folder moves behind the data-access layer (Part 31).
 *
 * The folder has no module of its own (`admin.module.ts` lists its controller
 * and service), so `TrackingLinksRecordedModule` below wires what production
 * wires: the controller, the service, the activity service the controller's
 * access log uses, the admin scope, and the real `UserDataModule` that gives
 * the service its `UserReadPort` and registers the `User` model the populate
 * needs. Only `AuthAdminGuard` and the rate limiter are stubbed (the limiter's
 * 429 lives in `auth/`, and a frozen clock could not trip it); the real
 * `RolesGuard` runs.
 *
 * Every row is synthetic. The connection holds one socket, so reads the
 * service starts together reach the driver in the order the code starts them.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Deeplink.name, schema: DeeplinkSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
    UserDataModule,
  ],
  controllers: [TrackingLinksController],
  providers: [
    TrackingLinksService,
    // #6402 Part 31: the service reads through its port, as AdminModule
    // wires it; the models it holds are registered above.
    TRACKING_LINKS_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
class TrackingLinksRecordedModule {}

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/tracking-links';
const ACTIVITY = 'admin_activity_events';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

/** A fixed ObjectId: `kind` 1 members, 2 links. */
const idOf = (kind: number, n: number) =>
  new Types.ObjectId(`66a2${kind}000000000000${String(n).padStart(7, '0')}`);
const member = (n: number) => idOf(1, n);
const link = (n: number) => idOf(2, n);

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });

/** The command as the driver puts it on the wire (BSON round trip). */
function onTheWire(command: Record<string, unknown>): Record<string, unknown> {
  const { BSON } = mongoose.mongo;
  return BSON.deserialize(BSON.serialize(command, { ignoreUndefined: false }));
}

function sessionOf(command: Record<string, unknown>): string {
  if (command.autocommit === false) {
    return command.startTransaction === true
      ? 'starts a transaction'
      : 'in the transaction';
  }
  return 'no transaction';
}

/** Each command on `collections` with its session, plus every commit or abort. */
function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (
          event.commandName === 'commitTransaction' ||
          event.commandName === 'abortTransaction'
        ) {
          seen.push({ op: event.commandName });
          return;
        }
        for (const row of summarizeMongoCommand(
          event.commandName,
          onTheWire(event.command),
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push({
              ...(row as Record<string, unknown>),
              session: sessionOf(event.command),
            });
          }
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/** A query that rejects when awaited or executed, whatever is chained on it. */
function rejectingQuery(error: Error): unknown {
  const query: Record<string, unknown> = {};
  for (const method of [
    'populate',
    'select',
    'sort',
    'skip',
    'limit',
    'lean',
    'hint',
    'maxTimeMS',
  ]) {
    query[method] = () => query;
  }
  query.exec = () => Promise.reject(error);
  query.then = (
    onFulfilled: (value: unknown) => unknown,
    onRejected: (reason: unknown) => unknown,
  ) => Promise.reject(error).then(onFulfilled, onRejected);
  return query;
}

/**
 * Runs `run` while the `nth` call of `model[method]` rejects (the others reach
 * the store as usual), as a database that went away for that one read.
 */
async function failing(
  model: Model<never>,
  method: 'find' | 'countDocuments',
  run: () => Promise<void>,
  nth = 1,
): Promise<void> {
  const target = model as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const original = target[method].bind(model);
  let calls = 0;
  const spy = jest.spyOn(target, method).mockImplementation((...args) => {
    calls += 1;
    return calls === nth
      ? rejectingQuery(new Error('mongo down'))
      : original(...args);
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
}

/**
 * Waits a moment, with a real timer, before the effects after it are read: a
 * read that a failed `Promise.all` left in flight still reaches the driver,
 * and the step's commands must hold it whichever way the race went. It
 * records nothing (an effect that answers `undefined` is left out of the file).
 */
function settled(ms = 60): EffectSource {
  return {
    begin: () => undefined,
    end: () =>
      new Promise<undefined>((resolve) => {
        setTimeout(() => resolve(undefined), ms);
      }),
  };
}

describeLocalMongo(
  'admin tracking links, recorded responses (#6402 Part 29)',
  () => {
    jest.setTimeout(120_000);
    const connRef = (): Connection => connection();
    let side: Connection;
    const sideRef = (): Connection => side;
    const { replay, connection } = useRecordedApp(
      'admin-tracking-links',
      baseMongoUri!,
      {
        modules: [TrackingLinksRecordedModule],
        guards: [AuthAdminGuard, RateLimitGuard],
        user: caller,
        mongo: { monitorCommands: true, maxPoolSize: 1 },
        newRowsIn: [],
        effects: {
          settle: settled(),
          activity: changedRowsIn(sideRef, ACTIVITY, { omitInsertedId: true }),
          commands: commandLog(connRef, [
            'deeplinks',
            'offers',
            'users',
            ACTIVITY,
          ]),
        },
      },
    );

    const model = (name: string) => connection().model(name);
    const collectionOf = (name: string) => model(name).collection;
    let clockStep = 0;

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().name),
        )
        .asPromise();
      for (const name of [Deeplink.name, Offer.name, User.name]) {
        await model(name).createIndexes();
      }
      const at = (iso: string) => new Date(iso);
      const createdAt = at('2026-11-01T00:00:00.000Z');
      const seeded = (n: number, extra: Record<string, unknown>) => ({
        _id: member(n),
        id_firebase: `synthetic-firebase-${n}`,
        email: `synthetic-${n}@example.invalid`,
        ...extra,
      });
      await collectionOf(User.name).insertMany([
        seeded(1, { username: 'synthetic-user-1', market: 'TH' }),
        seeded(2, { market: 'TH' }),
        seeded(3, { market: 'VN' }),
        // No market: the home market's scope reads it as Thai.
        seeded(4, {}),
      ]);
      await collectionOf(Offer.name).insertMany([
        {
          offer_id: 5001,
          offer_name: 'Synthetic Offer 5001',
          source: 'involve',
        },
        // A programme with no name stored.
        { offer_id: 5002, source: 'involve' },
        // Not used by any link: the offer read names ids, it never lists all.
        {
          offer_id: 5003,
          offer_name: 'Synthetic Offer 5003',
          source: 'involve',
        },
      ]);
      await collectionOf(Deeplink.name).insertMany([
        {
          _id: link(1),
          user_id: member(1),
          offer_id: 5001,
          merchant_id: 1,
          deeplink: 'https://example.invalid/t/1',
          source: 'involve',
          // Not in time order: the last element is the last click.
          click_date: [
            at('2026-11-12T02:00:00.000Z'),
            at('2026-11-10T01:00:00.000Z'),
          ],
          createdAt,
          updatedAt: at('2026-11-12T02:00:00.000Z'),
        },
        {
          _id: link(2),
          user_id: member(1),
          offer_id: 5002,
          merchant_id: 1,
          deeplink: 'https://example.invalid/t/2',
          source: 'optimise',
          createdAt,
          updatedAt: at('2026-11-14T00:00:00.000Z'),
        },
        {
          // A row from before `source` existed reads as Involve.
          _id: link(3),
          user_id: member(2),
          offer_id: 5001,
          merchant_id: 1,
          deeplink: 'https://example.invalid/t/3',
          click_date: [],
          createdAt,
          updatedAt: at('2026-11-08T00:00:00.000Z'),
        },
        {
          // Its offer has no row.
          _id: link(4),
          user_id: member(2),
          offer_id: 5099,
          merchant_id: 2,
          deeplink: 'https://example.invalid/t/4',
          source: 'involve',
          createdAt,
          updatedAt: at('2026-11-13T00:00:00.000Z'),
        },
        {
          _id: link(5),
          user_id: member(3),
          offer_id: 5001,
          merchant_id: 3,
          deeplink: 'https://example.invalid/t/5',
          source: 'accesstrade',
          createdAt,
          updatedAt: at('2026-11-09T00:00:00.000Z'),
        },
        {
          // No offer number at all.
          _id: link(6),
          user_id: member(4),
          merchant_id: 4,
          deeplink: 'https://example.invalid/t/6',
          source: 'involve',
          createdAt,
          updatedAt: at('2026-11-11T00:00:00.000Z'),
        },
        {
          // The member row is gone.
          _id: link(7),
          user_id: member(9),
          offer_id: 5002,
          merchant_id: 5,
          deeplink: 'https://example.invalid/t/7',
          source: 'involve',
          createdAt,
          updatedAt: at('2026-11-07T00:00:00.000Z'),
        },
        {
          // An Xtra click record, not a minted link.
          _id: link(8),
          user_id: member(1),
          offer_id: 5001,
          merchant_id: 6,
          deeplink: 'https://example.invalid/t/8',
          source: 'involve_xtra_click',
          click_date: [at('2026-11-10T03:00:00.000Z')],
          createdAt,
          updatedAt: at('2026-11-10T00:00:00.000Z'),
        },
        {
          // A legacy row with no link text and no timestamps: it sorts last.
          _id: link(9),
          user_id: member(2),
          offer_id: 5002,
          merchant_id: 7,
          source: 'involve',
        },
      ]);
    });

    afterAll(async () => {
      await side?.close();
    });

    beforeEach(() => {
      clockStep += 1;
      jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
      const objectId = Types.ObjectId as unknown as {
        PROCESS_UNIQUE: Uint8Array;
        index: number;
      };
      objectId.PROCESS_UNIQUE = new Uint8Array([6, 4, 0, 2, 9]);
      objectId.index = 0;
    });

    afterEach(() => {
      resetCaller();
    });

    const asHeadOffice = (name: string, path: string) =>
      it(name, () => replay(name, get(path)));

    const asCountries = (name: string, countryCodes: string[], path: string) =>
      it(name, async () => {
        caller.scope = { kind: 'country', countryCodes };
        await replay(name, get(path));
      });

    asHeadOffice('01-list-default-page-newest-first', ROUTE);
    asHeadOffice('02-list-second-page-of-three', `${ROUTE}?page=2&limit=3`);
    asHeadOffice('03-list-negative-page-reads-as-one', `${ROUTE}?page=-3`);
    asHeadOffice('04-list-limit-zero-reads-as-twenty', `${ROUTE}?limit=0`);
    asHeadOffice('05-list-limit-over-max-reads-as-100', `${ROUTE}?limit=101`);
    asHeadOffice('06-list-negative-limit-reads-as-one', `${ROUTE}?limit=-5`);
    asHeadOffice('07-list-page-text-is-refused', `${ROUTE}?page=abc`);
    asHeadOffice('08-list-limit-text-is-refused', `${ROUTE}?limit=abc`);
    asHeadOffice(
      '09-search-by-source-name-any-case',
      `${ROUTE}?search=%20Optimise%20`,
    );
    asHeadOffice(
      '10-search-by-member-id',
      `${ROUTE}?search=${member(1).toHexString()}`,
    );
    asHeadOffice(
      '11-search-by-part-of-an-email',
      `${ROUTE}?search=SYNTHETIC-3`,
    );
    asHeadOffice(
      '12-search-that-matches-nothing',
      `${ROUTE}?search=no-such-text`,
    );
    asHeadOffice(
      '13-user-id-filter',
      `${ROUTE}?userId=${member(1).toHexString()}`,
    );
    asHeadOffice(
      '14-user-id-malformed-is-refused',
      `${ROUTE}?userId=not-an-id`,
    );
    asHeadOffice(
      '15-user-id-and-search-together',
      `${ROUTE}?userId=${member(1).toHexString()}&search=optimise`,
    );
    asCountries('16-thai-admin-thai-and-unmarked-members', ['TH'], ROUTE);
    asCountries('17-vietnamese-admin-vietnamese-members', ['VN'], ROUTE);
    asCountries('18-admin-with-no-countries-reads-nothing', [], ROUTE);
    asCountries(
      '19-thai-admin-email-part-in-scope',
      ['TH'],
      `${ROUTE}?search=synthetic-`,
    );
    asCountries(
      '20-thai-admin-asks-for-a-vietnamese-one',
      ['TH'],
      `${ROUTE}?userId=${member(3).toHexString()}`,
    );
    asCountries(
      '21-thai-admin-second-page-of-two',
      ['TH'],
      `${ROUTE}?page=2&limit=2`,
    );

    it('22-no-identity-reads-then-refused', async () => {
      delete caller.sub;
      await replay('22-no-identity-reads-then-refused', get(ROUTE));
    });

    it('23-access-log-refused-fails-the-read', async () => {
      const name = '23-access-log-refused-fails-the-read';
      await side.db!.command({
        collMod: ACTIVITY,
        validator: { action: { $ne: 'tracking_link.list_viewed' } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await replay(name, get(ROUTE));
      } finally {
        await side.db!.command({
          collMod: ACTIVITY,
          validator: {},
          validationLevel: 'off',
        });
      }
    });

    it('24-link-read-fails', async () => {
      await failing(model(Deeplink.name) as never, 'find', () =>
        replay('24-link-read-fails', get(ROUTE)),
      );
    });

    it('25-link-count-fails', async () => {
      await failing(model(Deeplink.name) as never, 'countDocuments', () =>
        replay('25-link-count-fails', get(ROUTE)),
      );
    });

    it('26-offer-read-fails', async () => {
      await failing(model(Offer.name) as never, 'find', () =>
        replay('26-offer-read-fails', get(ROUTE)),
      );
    });

    it('27-email-search-read-fails', async () => {
      await failing(model(User.name) as never, 'find', () =>
        replay(
          '27-email-search-read-fails',
          get(`${ROUTE}?search=synthetic-3`),
        ),
      );
    });

    it('28-market-member-read-fails', async () => {
      caller.scope = { kind: 'country', countryCodes: ['TH'] };
      await failing(model(User.name) as never, 'find', () =>
        replay('28-market-member-read-fails', get(ROUTE)),
      );
    });

    it('29-market-read-fails-after-email-read', async () => {
      caller.scope = { kind: 'country', countryCodes: ['TH'] };
      await failing(
        model(User.name) as never,
        'find',
        () =>
          replay(
            '29-market-read-fails-after-email-read',
            get(`${ROUTE}?search=synthetic-1`),
          ),
        2,
      );
    });
  },
);
