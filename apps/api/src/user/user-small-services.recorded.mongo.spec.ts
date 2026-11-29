import path from 'node:path';

import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  GoGoPassBillingEvent,
  GoGoPassBillingEventSchema,
} from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { MongoGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.mongo.adapter';
import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import {
  UserIdentity,
  UserIdentitySchema,
} from './schemas/user-identity.schema';
import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { UserIdentityService } from './user-identity.service';

/**
 * #6399 Part 6. Records what UserIdentityService and
 * GoGoPassAccountLifecycleService return, warn and write before the move.
 * The output kept here is the fields each caller reads. Stored rows and
 * driver commands are the full writes. 12:00 on 16 Nov 2026 in Bangkok is
 * the frozen clock. Commands drop `$db`, `lsid` and `txnNumber`, and a
 * generated insert `_id`.
 */
const RECORDED_AT = new Date('2026-11-16T05:00:00.000Z');
const LATER = new Date('2026-12-01T00:00:00.000Z');
const EARLIER = new Date('2026-11-01T00:00:00.000Z');

const MEMBER = new Types.ObjectId('639906000000000000000001');
const OTHER = new Types.ObjectId('639906000000000000000002');
const MANUAL_MEMBER = new Types.ObjectId('639906000000000000000003');
const STARTED_MEMBER = new Types.ObjectId('639906000000000000000004');
const ACTIVATED_MEMBER = new Types.ObjectId('639906000000000000000005');
const IDENTITY_ACTIVE = new Types.ObjectId('639906000000000000000011');
const IDENTITY_RELEASED = new Types.ObjectId('639906000000000000000012');
const IDENTITY_HEX = new Types.ObjectId('639906000000000000000013');
const IDENTITY_OTHER = new Types.ObjectId('639906000000000000000014');
const MEMBERSHIP_ID = new Types.ObjectId('639906000000000000000021');
const MEMBERSHIP_OTHER = new Types.ObjectId('639906000000000000000022');
const MEMBERSHIP_MANUAL = new Types.ObjectId('639906000000000000000023');
const PERMIT_RESERVED = new Types.ObjectId('639906000000000000000031');
const PERMIT_STARTED = new Types.ObjectId('639906000000000000000032');
const PERMIT_ACTIVATED = new Types.ObjectId('639906000000000000000033');
const PERMIT_OTHER = new Types.ObjectId('639906000000000000000034');
const PERMIT_FREE = new Types.ObjectId('639906000000000000000035');
const BILLING_LINKED = new Types.ObjectId('639906000000000000000041');
const BILLING_APP = new Types.ObjectId('639906000000000000000042');
const BILLING_OTHER = new Types.ObjectId('639906000000000000000043');

const IDENTITIES = 'user_identities';
const MEMBERSHIPS = 'memberships';
const PERMITS = 'gogopass_enrollment_permits';
const BILLING = 'gogopass_billing_events';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

function documentWithoutId(value: unknown): unknown {
  const row = plain(value);
  if (row && typeof row === 'object' && !Array.isArray(row)) {
    const copy = { ...(row as Record<string, unknown>) };
    delete copy._id;
    return copy;
  }
  return row;
}

function summarize(
  commandName: string,
  command: Record<string, unknown>,
): unknown[] {
  const known = summarizeMongoCommand(commandName, command);
  if (known.length > 0) return known;
  if (commandName === 'insert' && Array.isArray(command.documents)) {
    return command.documents.map((document) => ({
      op: 'insert',
      collection: command.insert,
      document: documentWithoutId(document),
    }));
  }
  return [];
}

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
        for (const row of summarize(event.commandName, event.command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection))
            seen.push(row);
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

function hexId(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  if (
    typeof value === 'object' &&
    typeof (value as { toHexString?: () => string }).toHexString === 'function'
  ) {
    return (value as { toHexString: () => string }).toHexString();
  }
  return String(value);
}

function projectOwner(value: unknown): unknown {
  if (value == null) return null;
  return { user_id: hexId((value as { user_id?: unknown }).user_id) };
}

function projectList(value: unknown): unknown {
  const rows = Array.isArray(value) ? value : [];
  return rows.map((row) => {
    const item = row as { provider?: unknown; external_user_id?: unknown };
    return {
      provider: item.provider ?? null,
      external_user_id: item.external_user_id ?? null,
    };
  });
}

function projectPurge(value: unknown): unknown {
  return { identities: (value as { identities?: unknown }).identities ?? null };
}

async function settled(
  run: () => Promise<unknown>,
  project: (value: unknown) => unknown = (value) => value,
): Promise<unknown> {
  try {
    return { result: project(await run()) };
  } catch (error) {
    const thrown = error as { name?: string; message?: string };
    return {
      threw: thrown.name ?? 'unknown',
      message: thrown.message ?? String(error),
    };
  }
}

function throwingIdentityModel() {
  const fail = async () => {
    throw new Error('mongo down');
  };
  const model = Object.assign(
    jest.fn().mockImplementation(() => ({ save: fail })),
    {
      findOne: fail,
      updateOne: fail,
      find: () => ({ sort: () => ({ lean: fail }) }),
      deleteMany: fail,
    },
  );
  return model;
}

describeLocalMongo(
  'user small services, recorded output and row effects (#6399 Part 6)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let identities: Model<UserIdentity>;
    let memberships: Model<Membership>;
    let permits: Model<GoGoPassEnrollmentPermit>;
    let billing: Model<GoGoPassBillingEvent>;
    let identity: UserIdentityService;
    let identityDown: UserIdentityService;
    let identityReattribute: UserIdentityService;
    let lifecycle: GoGoPassAccountLifecycleService;
    let lifecycleDown: GoGoPassAccountLifecycleService;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/user-small-services'),
      {
        effects: {
          warnings: loggerWarningLog(),
          identities: changedRowsIn(conn, IDENTITIES, { omitInsertedId: true }),
          memberships: changedRowsIn(conn, MEMBERSHIPS),
          permits: changedRowsIn(conn, PERMITS),
          billing: changedRowsIn(conn, BILLING),
          commands: commandLog(conn, [
            IDENTITIES,
            MEMBERSHIPS,
            PERMITS,
            BILLING,
          ]),
        },
      },
    );

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      const database = `recorded_user_small_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      identities = connection.model(UserIdentity.name, UserIdentitySchema);
      memberships = connection.model(Membership.name, MembershipSchema);
      permits = connection.model(
        GoGoPassEnrollmentPermit.name,
        GoGoPassEnrollmentPermitSchema,
      );
      billing = connection.model(
        GoGoPassBillingEvent.name,
        GoGoPassBillingEventSchema,
      );
      await identities.createCollection();
      await identities.createIndexes();
      // The GoGoPass schemas' unique fences too, as production keeps them:
      // a seed they refuse is a state production cannot reach.
      await memberships.createCollection();
      await memberships.createIndexes();
      await permits.createCollection();
      await permits.createIndexes();
      await billing.createCollection();
      await billing.createIndexes();
      identity = new UserIdentityService(
        new MongoUserIdentityAdapter(identities as never),
      );
      identityDown = new UserIdentityService(
        new MongoUserIdentityAdapter(throwingIdentityModel() as never),
      );
      identityReattribute = new UserIdentityService(
        new MongoUserIdentityAdapter(identities as never),
        {
          reattributeQuarantined: async () => {
            throw new Error('partner scan failed');
          },
        },
      );
      lifecycle = new GoGoPassAccountLifecycleService(
        new MongoGoGoPassAccountLifecycleAdapter(
          memberships as never,
          permits as never,
          billing as never,
        ),
      );
      lifecycleDown = new GoGoPassAccountLifecycleService(
        new MongoGoGoPassAccountLifecycleAdapter(
          {
            updateOne: async () => {
              throw new Error('mongo down');
            },
          } as never,
          permits as never,
          billing as never,
        ),
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    beforeEach(async () => {
      await identities.deleteMany({});
      await memberships.deleteMany({});
      await permits.deleteMany({});
      await billing.deleteMany({});
    });

    const call = (
      service: string,
      method: string,
      input: Record<string, unknown>,
    ) => ({
      service,
      method,
      ...input,
    });

    async function seedIdentity(row: Record<string, unknown>) {
      await identities.collection.insertOne({
        released: false,
        linked_at: RECORDED_AT,
        metadata: {},
        ...row,
      });
    }

    it('01 links a free wallet and lowercases it', () =>
      replay(
        '01-link-insert',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'minipay',
          external: '0xABC',
        }),
        () =>
          settled(
            () =>
              identity.link({
                user_id: MEMBER,
                provider: 'minipay',
                external_user_id: '0xABC',
                verified_by: 'siwe',
              }),
            projectOwner,
          ),
      ));

    it('02 relinking the same wallet writes nothing', () =>
      replay(
        '02-link-same-user',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'minipay',
          external: '0xabc',
        }),
        () =>
          settled(
            () =>
              identity.link({
                user_id: MEMBER,
                provider: 'minipay',
                external_user_id: '0xabc',
              }),
            projectOwner,
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
        },
      ));

    it('03 a wallet another member holds is refused', () =>
      replay(
        '03-link-other-user',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'minipay',
          external: '0xabc',
        }),
        () =>
          settled(() =>
            identity.link({
              user_id: MEMBER,
              provider: 'minipay',
              external_user_id: '0xabc',
            }),
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
        },
      ));

    it('04 an empty external identity is refused before a read', () =>
      replay(
        '04-link-empty',
        call('UserIdentityService', 'link', {
          provider: 'line',
          external: '   ',
        }),
        () =>
          settled(() =>
            identity.link({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: '   ',
            }),
          ),
      ));

    it('05 release flips the active row', () =>
      replay(
        '05-release',
        call('UserIdentityService', 'release', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(() =>
            identity.release({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: 'U-line',
            }),
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-line',
          });
        },
      ));

    it('06 a blank release does not write', () =>
      replay(
        '06-release-empty',
        call('UserIdentityService', 'release', {
          provider: 'line',
          external: '',
        }),
        () =>
          settled(() =>
            identity.release({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: '',
            }),
          ),
      ));

    it('07 releasing a missing row changes nothing', () =>
      replay(
        '07-release-missing',
        call('UserIdentityService', 'release', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'missing',
        }),
        () =>
          settled(() =>
            identity.release({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: 'missing',
            }),
          ),
      ));

    it('08 find returns the active owner and skips a released row', () =>
      replay(
        '08-find-active',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'minipay',
          external: '0xABC',
        }),
        () =>
          settled(
            () => identity.findByProviderExternal('minipay', '0xABC'),
            projectOwner,
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_RELEASED,
            user_id: OTHER,
            provider: 'minipay',
            external_user_id: '0xabc',
            released: true,
          });
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
        },
      ));

    it('09 a missing identity is null', () =>
      replay(
        '09-find-missing',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'line',
          external: 'nobody',
        }),
        () =>
          settled(
            () => identity.findByProviderExternal('line', 'nobody'),
            projectOwner,
          ),
      ));

    it('10 an empty lookup reads nothing', () =>
      replay(
        '10-find-empty',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'line',
          external: '  ',
        }),
        () =>
          settled(
            () => identity.findByProviderExternal('line', '  '),
            projectOwner,
          ),
      ));

    it('11 list returns active identities, sorted, for that member', () =>
      replay(
        '11-list-active',
        call('UserIdentityService', 'listForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identity.listForUser(MEMBER), projectList),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
          await seedIdentity({
            _id: IDENTITY_RELEASED,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-line',
            released: true,
          });
          await seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'facebook',
            external_user_id: 'fb-other',
          });
          await seedIdentity({
            _id: IDENTITY_HEX,
            user_id: MEMBER,
            provider: 'facebook',
            external_user_id: 'fb-1',
          });
        },
      ));

    it('12 list can include released rows', () =>
      replay(
        '12-list-released',
        call('UserIdentityService', 'listForUser', {
          userId: MEMBER.toHexString(),
          includeReleased: true,
        }),
        () =>
          settled(
            () => identity.listForUser(MEMBER, { includeReleased: true }),
            projectList,
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-b',
          });
          await seedIdentity({
            _id: IDENTITY_RELEASED,
            user_id: MEMBER,
            provider: 'line',
            external_user_id: 'U-a',
            released: true,
          });
        },
      ));

    it('13 purge deletes both stored forms and leaves another member', () =>
      replay(
        '13-purge',
        call('UserIdentityService', 'purgeForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identity.purgeForUser(MEMBER), projectPurge),
        async () => {
          await seedIdentity({
            _id: IDENTITY_ACTIVE,
            user_id: MEMBER,
            provider: 'minipay',
            external_user_id: '0xabc',
          });
          await seedIdentity({
            _id: IDENTITY_HEX,
            user_id: MEMBER.toHexString(),
            provider: 'line',
            external_user_id: 'U-line',
          });
          await seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'facebook',
            external_user_id: 'fb-other',
          });
        },
      ));

    it('14 purging a member with no rows deletes nothing', () =>
      replay(
        '14-purge-none',
        call('UserIdentityService', 'purgeForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identity.purgeForUser(MEMBER), projectPurge),
      ));

    it('15 dual-write mints one row per filled column', () =>
      replay(
        '15-dual-write',
        call('UserIdentityService', 'dualWriteFromUserColumns', {
          userId: MEMBER.toHexString(),
        }),
        () =>
          settled(() =>
            identity.dualWriteFromUserColumns({
              _id: MEMBER,
              address: '0xABC',
              id_line: 'U-line',
              id_telegram: 'tg-1',
              id_google: 'goog-1',
              id_facebook: 'fb-1',
            }),
          ),
      ));

    it('16 blank columns write nothing', () =>
      replay(
        '16-dual-write-blank',
        call('UserIdentityService', 'dualWriteFromUserColumns', {
          userId: MEMBER.toHexString(),
          address: '',
        }),
        () =>
          settled(() =>
            identity.dualWriteFromUserColumns({
              _id: MEMBER,
              address: '  ',
              id_line: '',
            }),
          ),
      ));

    it('17 a column another member owns warns and is skipped', () =>
      replay(
        '17-dual-write-conflict',
        call('UserIdentityService', 'dualWriteFromUserColumns', {
          userId: MEMBER.toHexString(),
          line: 'U-line',
        }),
        () =>
          settled(() =>
            identity.dualWriteFromUserColumns({
              _id: MEMBER,
              id_line: 'U-line',
              id_telegram: 'tg-1',
            }),
          ),
        async () => {
          await seedIdentity({
            _id: IDENTITY_OTHER,
            user_id: OTHER,
            provider: 'line',
            external_user_id: 'U-line',
          });
        },
      ));

    it('18 a failed partner re-attribution warns and keeps the link', () =>
      replay(
        '18-link-reattribute-warns',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(
            () =>
              identityReattribute.link({
                user_id: MEMBER,
                provider: 'line',
                external_user_id: 'U-line',
              }),
            projectOwner,
          ),
      ));

    it('19 a down store on find throws', () =>
      replay(
        '19-find-store-down',
        call('UserIdentityService', 'findByProviderExternal', {
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(
            () => identityDown.findByProviderExternal('line', 'U-line'),
            projectOwner,
          ),
      ));

    it('20 a down store on link throws', () =>
      replay(
        '20-link-store-down',
        call('UserIdentityService', 'link', {
          userId: MEMBER.toHexString(),
          provider: 'line',
          external: 'U-line',
        }),
        () =>
          settled(() =>
            identityDown.link({
              user_id: MEMBER,
              provider: 'line',
              external_user_id: 'U-line',
            }),
          ),
      ));

    it('21 a down store on list throws', () =>
      replay(
        '21-list-store-down',
        call('UserIdentityService', 'listForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identityDown.listForUser(MEMBER)),
      ));

    it('22 a down store on purge throws', () =>
      replay(
        '22-purge-store-down',
        call('UserIdentityService', 'purgeForUser', {
          userId: MEMBER.toHexString(),
        }),
        () => settled(() => identityDown.purgeForUser(MEMBER)),
      ));

    /**
     * Rows production can hold under the unique fences `beforeAll` builds:
     * one membership and one permit per member. The member holds the
     * reserved permit; other members hold the purchase-started and the
     * activated ones, and the free permit names nobody.
     */
    async function seedGoGoPass(appUserId: string) {
      await memberships.collection.insertOne({
        _id: MEMBERSHIP_ID,
        user_id: MEMBER,
        source: 'revenuecat',
        status: 'active',
        will_renew: true,
        provider_status: 'active',
        provider_app_user_id: appUserId,
        provider_management_url: 'https://example.test/manage',
        benefits_terminated_at: LATER,
        end_date: LATER,
        last_verified_at: EARLIER,
        tier_id: OTHER,
        tier_assignment_started_at: EARLIER,
        start_date: EARLIER,
      });
      await memberships.collection.insertOne({
        _id: MEMBERSHIP_OTHER,
        user_id: OTHER,
        source: 'revenuecat',
        status: 'active',
        will_renew: true,
        provider_app_user_id: 'rc-other',
        benefits_terminated_at: LATER,
        end_date: LATER,
        tier_id: OTHER,
        tier_assignment_started_at: EARLIER,
        start_date: EARLIER,
      });
      await memberships.collection.insertOne({
        _id: MEMBERSHIP_MANUAL,
        user_id: MANUAL_MEMBER,
        source: 'admin',
        status: 'active',
        will_renew: false,
        end_date: LATER,
        tier_id: OTHER,
        tier_assignment_started_at: EARLIER,
        start_date: EARLIER,
      });
      await permits.collection.insertMany([
        {
          _id: PERMIT_RESERVED,
          slot: 1,
          status: 'reserved',
          user_id: MEMBER,
          app_user_id: appUserId,
          activated_at: EARLIER,
          reservation_attempt_id: 'attempt-1',
          reserved_until: LATER,
        },
        {
          _id: PERMIT_STARTED,
          slot: 2,
          status: 'purchase_started',
          user_id: STARTED_MEMBER,
          app_user_id: 'rc-started',
          purchase_started_at: EARLIER,
          reconciliation_history: [
            { action: 'released_after_provider_inactive', at: EARLIER },
          ],
        },
        {
          _id: PERMIT_ACTIVATED,
          slot: 3,
          status: 'activated',
          user_id: ACTIVATED_MEMBER,
          app_user_id: 'rc-activated',
          reservation_attempt_id: 'attempt-3',
          reserved_until: LATER,
        },
        {
          _id: PERMIT_OTHER,
          slot: 4,
          status: 'reserved',
          user_id: OTHER,
          app_user_id: 'rc-other',
        },
        {
          _id: PERMIT_FREE,
          slot: 5,
          status: 'available',
        },
      ]);
      await billing.collection.insertMany([
        {
          _id: BILLING_LINKED,
          provider: 'revenuecat',
          event_id: 'evt-linked',
          user_id: MEMBER,
          app_user_id: appUserId,
          price_minor: 100,
        },
        {
          _id: BILLING_APP,
          provider: 'revenuecat',
          event_id: 'evt-app',
          app_user_id: appUserId,
          price_minor: 200,
        },
        {
          _id: BILLING_OTHER,
          provider: 'revenuecat',
          event_id: 'evt-other',
          user_id: OTHER,
          app_user_id: 'rc-other',
          price_minor: 300,
        },
      ]);
    }

    it('23 erasure updates this member and leaves everyone else', () =>
      replay(
        '23-anonymize-found',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
          revenueCatAppUserId: 'rc-member-1',
        }),
        () =>
          settled(() =>
            lifecycle.prepareAnonymization(MEMBER, RECORDED_AT, 'rc-member-1'),
          ),
        () => seedGoGoPass('rc-member-1'),
      ));

    it('24 a member with no rows still completes', () =>
      replay(
        '24-anonymize-missing',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
        }),
        () =>
          settled(() => lifecycle.prepareAnonymization(MEMBER, RECORDED_AT)),
      ));

    it('25 a blank RevenueCat id does not match another app user id', () =>
      replay(
        '25-anonymize-blank-rc',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
          revenueCatAppUserId: '   ',
        }),
        () =>
          settled(() =>
            lifecycle.prepareAnonymization(MEMBER, RECORDED_AT, '   '),
          ),
        () => seedGoGoPass('rc-member-1'),
      ));

    it('26 a down membership store throws and leaves the permits', () =>
      replay(
        '26-anonymize-store-down',
        call('GoGoPassAccountLifecycleService', 'prepareAnonymization', {
          userId: MEMBER.toHexString(),
        }),
        () =>
          settled(() =>
            lifecycleDown.prepareAnonymization(
              MEMBER,
              RECORDED_AT,
              'rc-member-1',
            ),
          ),
        () => seedGoGoPass('rc-member-1'),
      ));
  },
);
