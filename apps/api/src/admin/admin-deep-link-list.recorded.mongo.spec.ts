import { Module, type Provider } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { MediaModule } from 'src/media/media.module';
import { StoredMediaService } from 'src/media/stored-media.service';
import { Offer } from 'src/offer/schemas/offer.schema';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type {
  EffectSource,
  RecordedRequest,
} from 'src/test-support/recorded-response';
import { User } from 'src/user/schemas/user.schema';

import { AdminActivityEvent } from './activity/schemas/admin-activity-event.schema';
import {
  RECORDING_ADMIN,
  commandLog,
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { asCaller, setStepClock } from './brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import {
  commandLog as wireTextLog,
  storeFailures,
} from './member-activity/testing/recorded-effects';
import { AdminRegion } from './scope/admin-region.schema';
import { rowChanges } from './search/testing/search-recording-kit';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';

/**
 * #6865 step 2: what `GET /admin/get-deep-link-list` answers, which driver
 * commands it sends and which access-log row it writes, recorded on today's
 * code before #6402 Part 31 moves `AdminService.getDeepLinkList` behind the
 * data-access layer.
 *
 * THE ROUTE. `AdminController.getDeepLinkList` reads no query parameter. It
 * resolves the caller's scope, calls `getDeepLinkList(access)` and logs the
 * read (`tracking_link.list_viewed`, its subject ids taken from `user_id`).
 * The service answers `[]` at once for a scope with no country, and otherwise
 * runs ONE aggregation on `deeplinks`, with no `$match`, `$sort` or `$limit`
 * of its own: every link is read in the store's natural order and kept only
 * when both joins find a row.
 * - `offers`: the offer whose `offer_id` equals the link's and whose source,
 *   `'involve'` when missing or null, equals the link's source, `'involve'`
 *   when missing or null; `$limit: 1` keeps the first such offer, and
 *   `$unwind` drops a link with none. The whole offer document is joined.
 * - `users`: the member whose `_id` is the link's `user_id`; for a scoped
 *   admin only a member whose `market` is in the scope's countries (with
 *   `null`, which also matches a missing market, when Thailand is one of
 *   them); projected to `{ _id, email }`, and `$unwind` drops a link with none.
 *
 * THE APP. `AdminOfferRoutesRecordedModule` (the real `AdminController` and
 * `AdminService`, with the admin scope, roles and audit modules), imported as
 * it is. The admin guards are replaced, so the real `RolesGuard` runs; the
 * image store is a stand-in that refuses every call (no step reaches it).
 *
 * KEPT, per step: the request, the status, the headers and the body (byte for
 * byte); the driver commands on the six collections the route reads or
 * writes, twice: `commands`, in the order sent, each as the shared summary
 * with its transaction, and `wire`, each as the whole command as the driver
 * put it on the wire, as one text, sorted. A text compares byte for byte, so
 * the key order of the pipeline, of each `$lookup` and of the audit row is
 * pinned. Also every row change in `deeplinks`, `offers`, `users`,
 * `useradmins` and `admin_activity_events`, read through a second connection
 * that does not monitor commands; every log line; and the store failures a
 * step injected.
 *
 * THE CLOCK. Every Date reads the frozen clock: 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's number in minutes. Seeds are dated 1 Oct to 3 Nov
 * 2026, before every step's clock.
 * The only ids in a recording are seeded ones and the audit row's, which this
 * process mints from the frozen clock and a pinned counter; a `getMore`'s
 * cursor id is the server's, and neither log keeps it. The read-event TTL
 * index is dropped once before the first step: a row stamped to expire on
 * 15 Nov 2027 would otherwise be deleted mid-run on any later date.
 *
 * THE DECOYS (the world of step 100 and most others). Offers that share an
 * `offer_id` are stored BEFORE the offer the link must join: an optimise and a
 * blank-source 5001 before the Involve 5001, an Involve 5008 before the
 * AccessTrade 5008, and an Involve 5006 before a legacy 5006 with no source
 * (the two that `$limit: 1` chooses between). Each default has a row that
 * joins only through it: a link with no source joins an Involve offer (5004),
 * an Involve link joins an offer with no source (5002), and a link with a
 * null source joins an offer with a null source (5014). Unknown ids sort
 * between stored ones: offer 5003 sits between 5002 and 5004, member 5
 * between members 4 and 6. An optimise link to an offer stored only as
 * Involve (5010), a link whose member or offer id is text, and a link with no
 * member are each dropped. A link with no `offer_id` joins the one offer with
 * no `offer_id`. The members cover every market a scope can name (TH, VN,
 * PH, LA), one outside every region (SG), a missing and a null market, and
 * the near misses `th`, ` TH` and `''`. The links are stored in an order
 * that is none of their id, member, offer, `createdAt` or `updatedAt` orders,
 * either way, so a sort shows. The scope read of a token with no scope has a
 * scoped admin row stored before the row it names (308), and scoped rows on
 * both sides of an id with no row (309).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ROUTE = '/admin/get-deep-link-list';
/** 12:00 on 15 Nov 2026 in Bangkok; a step's clock adds its number in minutes. */
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
/** The read events' TTL index on `admin_activity_events`. */
const READ_EVENT_TTL_INDEX = 'ttl_admin_activity_read_event';

/**
 * A fixed, synthetic id: `6865` marks the ticket, then a group number and a
 * counter. Seeds use it so a recording names the same row on every run.
 */
function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6865${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const linkId = (n: number) => fixedId(2, n);
const offerObjectId = (n: number) => fixedId(3, n);
const adminId = (n: number) => fixedId(4, n);

const SEEDED_AT = new Date('2026-10-01T05:00:00.000Z');
/** 10:00 in Bangkok on a day of October or November 2026. */
const on = (day: string) => new Date(`2026-${day}T03:00:00.000Z`);

/** A row without the listed keys (a stored row that never had them). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** One member, with fields the join's `{ email: 1 }` projection must drop. */
function member(n: number, row: Row = {}): Row {
  return {
    _id: memberId(n),
    email: `synthetic-${n}@example.invalid`,
    username: `synthetic-member-${n}`,
    id_firebase: `synthetic-firebase-${n}`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}

const MEMBERS: Row[] = [
  member(1, { market: 'TH' }),
  member(2, { market: 'VN' }),
  // No market at all: a Thai scope's `null` matches it.
  member(3),
  member(4, { market: null }),
  // Member 5 is never stored: the unknown member sorts between 4 and 6.
  member(6, { market: 'PH' }),
  member(7, { market: 'LA' }),
  // In no region's countries.
  member(8, { market: 'SG' }),
  // Near misses of 'TH' that no scope names.
  member(9, { market: 'th' }),
  member(10, { market: '' }),
  without(member(11, { market: 'TH' }), 'email'),
  member(12, { market: ' TH' }),
];

/** One offer row; most hold only what the join reads and a name. */
const offer = (n: number, row: Row): Row => ({ _id: offerObjectId(n), ...row });

const OFFERS: Row[] = [
  // Three offers number 5001; only the Involve one, stored last, may join an
  // Involve link.
  offer(1, {
    offer_id: 5001,
    source: 'optimise',
    offer_name: 'Synthetic Optimise 5001',
  }),
  offer(2, {
    offer_id: 5001,
    source: '',
    offer_name: 'Synthetic Blank Source 5001',
  }),
  offer(3, {
    offer_id: 5001,
    source: 'involve',
    offer_name: 'Synthetic Involve 5001',
    merchant_id: 9001,
    status: 'approved',
    countries_iso: ['TH'],
    currency: 'THB',
    commission_store: 4,
    legacy_note: 'a field the offer schema does not name',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
  }),
  // No source: read as Involve on the offer's side of the join.
  offer(4, { offer_id: 5002, offer_name: 'Synthetic Legacy 5002' }),
  offer(5, {
    offer_id: 5004,
    source: 'involve',
    offer_name: 'Synthetic Involve 5004',
  }),
  // Two offers an Involve link to 5006 matches: `$limit: 1` keeps the first.
  offer(6, {
    offer_id: 5006,
    source: 'involve',
    offer_name: 'Synthetic Involve 5006 stored first',
  }),
  offer(7, {
    offer_id: 5006,
    offer_name: 'Synthetic Legacy 5006 stored second',
  }),
  // The Involve twin is stored before the AccessTrade offer.
  offer(8, {
    offer_id: 5008,
    source: 'involve',
    offer_name: 'Synthetic Involve 5008',
  }),
  offer(9, {
    offer_id: 5008,
    source: 'accesstrade',
    offer_name: 'Synthetic AccessTrade 5008',
  }),
  // Only an Involve 5010: an optimise link to 5010 joins nothing.
  offer(10, {
    offer_id: 5010,
    source: 'involve',
    offer_name: 'Synthetic Involve 5010',
  }),
  offer(11, {
    offer_id: 5012,
    source: 'involve_xtra_click',
    offer_name: 'Synthetic Xtra Click 5012',
  }),
  offer(12, {
    offer_id: 5014,
    source: null,
    offer_name: 'Synthetic Null Source 5014',
  }),
  offer(13, {
    source: 'involve',
    offer_name: 'Synthetic Offer With No Number',
  }),
  offer(14, {
    offer_id: 5016,
    source: 'optimise',
    offer_name: 'Synthetic Optimise 5016',
  }),
];

/**
 * One link row, as a mint stores it unless the step says otherwise. The two
 * dates are a day of October or November 2026.
 */
function link(n: number, created: string, updated: string, row: Row): Row {
  return {
    _id: linkId(n),
    ...row,
    merchant_id: 9000 + n,
    deeplink: `https://example.invalid/d/${n}`,
    createdAt: on(created),
    updatedAt: on(updated),
    __v: 0,
  };
}

/**
 * The links, in the order they are stored (which is the order they are
 * answered in): in every step of this world that answers two links or more,
 * that order is none of their id, member, offer, `createdAt` or `updatedAt`
 * orders, ascending or descending.
 */
const LINKS: Row[] = [
  // Joins the offer with no source.
  link(3, '10-04', '10-30', {
    user_id: memberId(2),
    offer_id: 5002,
    source: 'involve',
  }),
  // No offer number: joined to the one offer that has none.
  link(10, '10-12', '10-29', { user_id: memberId(11), source: 'involve' }),
  {
    // Every field a mint writes, plus one the schema does not name: the read
    // has no projection, so all of them reach the answer.
    _id: linkId(7),
    user_id: memberId(1),
    offer_id: 5001,
    merchant_id: 9007,
    deeplink: 'https://example.invalid/d/7',
    // Not in time order: the read returns the array as stored.
    click_date: [on('11-03'), on('11-01')],
    source: 'involve',
    destination_url: 'https://shop.example.invalid/p/7',
    destination_hash: 'synthetic-destination-7',
    legacy_note: 'a field the link schema does not name',
    createdAt: on('10-11'),
    updatedAt: on('11-03'),
    __v: 0,
  },
  // No source: read as Involve on the link's side of the join.
  link(12, '10-02', '10-12', { user_id: memberId(3), offer_id: 5004 }),
  // No source on either side.
  link(1, '10-15', '10-25', { user_id: memberId(4), offer_id: 5002 }),
  // No offer 5003 is stored (5002 and 5004 are).
  link(9, '10-08', '10-09', {
    user_id: memberId(1),
    offer_id: 5003,
    source: 'involve',
  }),
  // Member 5 is not stored (4 and 6 are).
  link(5, '10-06', '10-07', {
    user_id: memberId(5),
    offer_id: 5001,
    source: 'involve',
  }),
  // Two offers match; the one stored first is joined.
  link(14, '10-01', '10-20', {
    user_id: memberId(6),
    offer_id: 5006,
    source: 'involve',
  }),
  link(2, '10-13', '10-28', {
    user_id: memberId(7),
    offer_id: 5008,
    source: 'accesstrade',
  }),
  // Only an Involve 5010 is stored.
  link(11, '10-09', '10-11', {
    user_id: memberId(8),
    offer_id: 5010,
    source: 'optimise',
  }),
  // A click record, not a minted link: the read does not filter it out.
  link(6, '10-03', '10-27', {
    user_id: memberId(8),
    offer_id: 5012,
    source: 'involve_xtra_click',
  }),
  // A null source, joined to an offer whose source is null too.
  link(13, '10-16', '10-26', {
    user_id: memberId(9),
    offer_id: 5014,
    source: null,
  }),
  link(4, '10-07', '10-21', {
    user_id: memberId(10),
    offer_id: 5001,
    source: 'involve',
  }),
  link(8, '10-05', '10-19', {
    user_id: memberId(12),
    offer_id: 5016,
    source: 'optimise',
  }),
  // The member id stored as text: no member `_id` equals it.
  link(15, '10-14', '10-24', {
    user_id: memberId(1).toHexString(),
    offer_id: 5001,
    source: 'involve',
  }),
  // The offer number stored as text: no offer number equals it.
  link(16, '10-10', '10-23', {
    user_id: memberId(1),
    offer_id: '5001',
    source: 'involve',
  }),
  // No member at all.
  link(17, '10-17', '10-22', { offer_id: 5001, source: 'involve' }),
];

/**
 * One admin account row (`useradmins`). The route reads it, by the token's
 * subject, only when the token carries no scope.
 */
function admin(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `synthetic-admin-${n}`,
    email: `synthetic-admin-${n}@example.invalid`,
    role: 'viewer',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    __v: 0,
    ...row,
  };
}
const adminOf = (countryCodes: string[]) => ({
  scope: { kind: 'country', countryCodes },
});
/**
 * Step 308: the row the token names has no scope (as legacy rows have), and
 * a Vietnamese admin whose id sorts below it is stored first.
 */
const ADMINS_ROW_WITHOUT_SCOPE: Row[] = [admin(0, adminOf(['VN'])), admin(1)];
/**
 * Step 309: no row has the token's id (3); rows sort on both sides of it, the
 * one above stored first.
 */
const ADMINS_AROUND_A_MISSING_ROW: Row[] = [
  admin(4, adminOf(['TH'])),
  admin(2, adminOf(['VN'])),
];

/** 102 links of one member to one offer: one more than the first batch. */
const MANY_LINKS: Row[] = Array.from({ length: 102 }, (_, i) => ({
  _id: linkId(1000 + i),
  user_id: memberId(1),
  offer_id: 6001,
  source: 'involve',
}));
const MANY_OFFERS: Row[] = [
  offer(20, {
    offer_id: 6001,
    source: 'involve',
    offer_name: 'Synthetic 6001',
  }),
];

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const NO_ROLE = { role: undefined };
const CUSTOM = {
  role: 'synthetic-custom-role',
  permissions: ['tracking:view', 'members:view'],
};
const NO_SUBJECT = { sub: '', username: '' };
const countries = (...countryCodes: string[]) => ({
  scope: { kind: 'country', countryCodes },
});
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_SUCH_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
/** A caller whose token has no scope: the scope is read from its stored row. */
const tokenWithNoScope = (n: number) => ({
  sub: adminId(n).toHexString(),
  username: `synthetic-admin-${n}@example.invalid`,
  role: 'viewer',
  scope: undefined,
});

const LIST: RecordedRequest = { method: 'GET', path: ROUTE };
const listWith = (query: string): RecordedRequest => ({
  method: 'GET',
  path: `${ROUTE}?${query}`,
});

const LIFECYCLE = new Set([
  'onModuleInit',
  'onApplicationBootstrap',
  'onModuleDestroy',
  'beforeApplicationShutdown',
  'onApplicationShutdown',
  'then',
  'constructor',
  'toJSON',
]);

/** A service stand-in that refuses any call by name: no step reaches it. */
function refusing(token: object, name: string): Provider {
  return {
    provide: token as never,
    useValue: new Proxy(
      {},
      {
        get(_target, key) {
          if (typeof key !== 'string' || LIFECYCLE.has(key)) return undefined;
          return () => {
            throw new Error(
              `${name}.${key} is a stand-in in this recorded spec: the deep-link list never calls it`,
            );
          };
        },
      },
    ),
  };
}

@Module({
  providers: [refusing(StoredMediaService, 'StoredMediaService')],
  exports: [StoredMediaService],
})
class DeepLinkListMediaStandInModule {}

/**
 * The wire texts with any character outside printable ASCII written as
 * `<U+XXXX>`, as the other effect sources write it, so a recording stays
 * ASCII whatever a command carries.
 */
function asciiTexts(source: EffectSource): EffectSource {
  return {
    begin: () => source.begin(),
    async end() {
      const texts = (await source.end()) as string[];
      return texts.map((text) =>
        text.replace(
          /[^\t\n\r -~]/g,
          (ch) =>
            `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
        ),
      );
    },
  };
}

type World = {
  links?: Row[];
  offers?: Row[];
  members?: Row[];
  admins?: Row[];
};

type StepOptions = {
  world?: World;
  as?: Row;
  around?: (go: () => Promise<void>) => Promise<void>;
};

describeLocalMongo(
  'GET /admin/get-deep-link-list, recorded on real MongoDB (#6865)',
  () => {
    jest.setTimeout(120_000);
    let side: Connection;
    let booted: () => Connection = () => {
      throw new Error('The recorded app has not booted yet.');
    };
    const failures = storeFailures(() => booted());
    const collectionOf = (model: string) =>
      booted().model(model).collection.collectionName;
    /** The collections whose commands each step keeps. */
    const commanded = () =>
      [
        Deeplink.name,
        Offer.name,
        User.name,
        AdminRegion.name,
        UserAdmin.name,
        AdminActivityEvent.name,
      ].map(collectionOf);
    /** The collections whose row changes each step keeps. */
    const watched = () =>
      [
        Deeplink.name,
        Offer.name,
        User.name,
        UserAdmin.name,
        AdminActivityEvent.name,
      ].map(collectionOf);
    const { replay, connection } = useAdminSlice(
      'admin-deep-link-list',
      baseMongoUri!,
      {
        module: AdminOfferRoutesRecordedModule,
        guards: [
          AuthAdminGuard,
          AdminForwarderGuard,
          RateLimitGuard,
          WebMcpBudgetGuard,
        ],
        user: caller,
        standIns: [[MediaModule, DeepLinkListMediaStandInModule]],
        bootstrapWork: [[CountriesService.prototype, 'seedCompiledCountries']],
        env: {
          JWT_ADMIN_SECRET: 'recorded-secret',
          R2_PUBLIC_BASE_URL: 'https://media.example.invalid',
          R2_TRUSTED_EXTRA_ORIGINS: undefined,
          RAILWAY_ENVIRONMENT_NAME: undefined,
          // On, the read is logged instead of stored.
          MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
        },
        mongo: { monitorCommands: true },
        // The audit rows are read by `rows`, through the second connection.
        newRowsIn: [],
        effects: {
          commands: commandLog(() => connection(), commanded),
          wire: asciiTexts(wireTextLog(() => connection(), commanded)),
          rows: rowChanges(() => side, watched),
          logs: everyLogEffect(),
          failures: failures.source,
        },
      },
    );
    booted = connection;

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
      // The indexes production has on the three collections the read joins,
      // whatever a schema's `autoIndex` says (the link schema's is off).
      for (const name of [Deeplink.name, Offer.name, User.name]) {
        await connection().model(name).createIndexes();
      }
      await side
        .collection(collectionOf(AdminActivityEvent.name))
        .dropIndex(READ_EVENT_TTL_INDEX);
    });

    afterAll(async () => {
      await side?.close();
    });

    async function replaceRows(
      collection: string,
      rows: readonly Row[],
    ): Promise<void> {
      await side.collection(collection).deleteMany({});
      if (rows.length > 0) {
        await side
          .collection(collection)
          .insertMany(rows.map((row) => ({ ...row })));
      }
    }

    /**
     * Each step stores its own world, empties the audit log, pins the id
     * counter and sets its own clock, so it never starts from what an earlier
     * step left and a run narrowed to one step replays it.
     */
    async function world(more: World, stepName: string): Promise<void> {
      await replaceRows(collectionOf(Deeplink.name), more.links ?? LINKS);
      await replaceRows(collectionOf(Offer.name), more.offers ?? OFFERS);
      await replaceRows(collectionOf(User.name), more.members ?? MEMBERS);
      await replaceRows(collectionOf(UserAdmin.name), more.admins ?? []);
      await replaceRows(collectionOf(AdminActivityEvent.name), []);
      pinObjectIds([6, 8, 6, 5, 2]);
      setStepClock(stepName, STEP_BASE);
    }

    const numbers = new Set<number>();
    const step = (
      stepName: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ) => {
      const number = Number.parseInt(stepName, 10);
      if (Number.isNaN(number) || numbers.has(number)) {
        throw new Error(
          `Step "${stepName}" needs a number of its own: the number is its clock.`,
        );
      }
      numbers.add(number);
      it(stepName, async () => {
        await world(opts.world ?? {}, stepName);
        await asCaller(caller, opts.as ?? {}, async () => {
          const go = () => replay(stepName, req);
          await (opts.around ? opts.around(go) : go());
        });
      });
    };

    /** The link read (`deeplinks` aggregate) fails when it runs. */
    const linkStoreDown = async (go: () => Promise<void>) => {
      const restore = failures.failOn({ name: Deeplink.name }, 'aggregate', 1);
      try {
        await go();
      } finally {
        restore();
      }
    };

    /** The server refuses the access-log row the read writes. */
    const accessLogRefused = async (go: () => Promise<void>) => {
      await side.db.command({
        collMod: collectionOf(AdminActivityEvent.name),
        validator: { action: { $ne: 'tracking_link.list_viewed' } },
        validationLevel: 'strict',
        validationAction: 'error',
      });
      try {
        await go();
      } finally {
        await side.db.command({
          collMod: collectionOf(AdminActivityEvent.name),
          validator: {},
          validationLevel: 'off',
        });
      }
    };

    describe('who may read', () => {
      step(
        '100-head-office-reads-every-link-whose-offer-and-member-join',
        LIST,
      );
      step('101-viewer-reads-the-same-list', LIST, { as: VIEWER });
      step('102-a-token-with-no-role-reads-as-a-viewer', LIST, { as: NO_ROLE });
      step('103-custom-role-is-refused-before-any-read', LIST, { as: CUSTOM });
      step(
        '104-caller-with-no-identity-reads-then-the-access-log-refuses',
        LIST,
        { as: NO_SUBJECT },
      );
    });

    describe('what the route reads from the request', () => {
      step(
        '110-paging-sort-search-and-market-parameters-are-ignored',
        listWith(
          `page=2&limit=1&skip=1&sort=-createdAt&search=synthetic-1&market=VN&userId=${memberId(1).toHexString()}`,
        ),
      );
      step(
        '111-invalid-parameter-values-are-ignored',
        listWith('page=abc&limit=-5&skip=x&sort[$gt]=&userId=not-an-id'),
      );
    });

    describe('what the joins keep', () => {
      step('200-no-links-answers-an-empty-list', LIST, {
        world: { links: [] },
      });
      step('201-links-with-no-offers-answer-an-empty-list', LIST, {
        world: { offers: [] },
      });
      step('202-links-and-offers-with-no-members-answer-an-empty-list', LIST, {
        world: { members: [] },
      });
      step('203-102-links-past-the-first-batch-are-all-answered', LIST, {
        world: { links: MANY_LINKS, offers: MANY_OFFERS },
      });
    });

    describe('the admin scope', () => {
      step('300-thai-country-team-sees-thai-and-no-market-members', LIST, {
        as: countries('TH'),
      });
      step('301-vietnamese-country-team-sees-only-vietnamese-members', LIST, {
        as: countries('VN'),
      });
      step(
        '302-team-for-vietnam-and-thailand-sees-both-and-no-market-members',
        LIST,
        { as: countries('VN', 'TH') },
      );
      step('303-region-sees-its-four-countries-and-no-market-members', LIST, {
        as: REGION,
      });
      step(
        '304-region-that-names-no-region-reads-nothing-and-sends-no-read',
        LIST,
        { as: NO_SUCH_REGION },
      );
      step(
        '305-country-team-with-no-countries-reads-nothing-and-sends-no-read',
        LIST,
        { as: countries() },
      );
      step('306-lower-case-country-code-reads-as-thailand', LIST, {
        as: countries('th'),
      });
      step(
        '307-team-with-no-countries-reads-nothing-while-the-link-store-is-down',
        LIST,
        { as: countries(), around: linkStoreDown },
      );
      step(
        '308-admin-whose-stored-row-has-no-scope-reads-as-head-office',
        LIST,
        {
          as: tokenWithNoScope(1),
          world: { admins: ADMINS_ROW_WITHOUT_SCOPE },
        },
      );
      // Production's admin guard refuses a token whose admin row is gone
      // before the route runs; the stand-in guard lets it in, so this step
      // pins only the scope read's id, with rows stored on both sides of it.
      step(
        '309-a-token-whose-admin-row-is-missing-reads-as-head-office',
        LIST,
        {
          as: tokenWithNoScope(3),
          world: { admins: ADMINS_AROUND_A_MISSING_ROW },
        },
      );
    });

    describe('store failures', () => {
      step('400-the-link-read-fails', LIST, { around: linkStoreDown });
      step('410-the-access-log-refuses-the-row-after-the-read', LIST, {
        around: accessLogRefused,
      });
    });
  },
);
