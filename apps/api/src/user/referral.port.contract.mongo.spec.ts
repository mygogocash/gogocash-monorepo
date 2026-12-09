import mongoose, { Types, type Connection, type Model } from 'mongoose';

import {
  ReferralProgramme,
  ReferralProgrammeSchema,
} from 'src/point/schemas/referral-programme.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoReferralAdapter } from './referral.mongo.adapter';
import { describeReferralPortContract } from './referral.port.contract';
import {
  ReferralCodeEntry,
  ReferralCodeEntrySchema,
} from './schemas/referral-code-entry.schema';
import {
  ReferralFunnelDay,
  ReferralFunnelDaySchema,
} from './schemas/referral-funnel-day.schema';
import {
  ReferralLinkOpen,
  ReferralLinkOpenSchema,
} from './schemas/referral-link-open.schema';
import {
  ReferralVisit,
  ReferralVisitSchema,
} from './schemas/referral-visit.schema';
import { User, UserSchema } from './schemas/user.schema';

type Row = Record<string, unknown> & { _id: Types.ObjectId };

/**
 * A command value as the driver serialises it: a Mongoose array (a Proxy)
 * becomes a plain array and a subdocument its `toBSON()` object, so the
 * comparison sees the values sent. Dates and ObjectIds stay as they are.
 */
function plain(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value, plain);
  if (
    value === null ||
    typeof value !== 'object' ||
    value instanceof Date ||
    '_bsontype' in value
  ) {
    return value;
  }
  const bson = (value as { toBSON?: () => unknown }).toBSON;
  const source =
    typeof bson === 'function' ? (bson.call(value) as object) : value;
  return Object.fromEntries(
    Object.entries(source).map(([key, inner]) => [key, plain(inner)]),
  );
}

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

describeMongo('MongoReferralAdapter on a real replica set', () => {
  let connection: Connection;
  let visits: Model<ReferralVisit>;
  let programmes: Model<ReferralProgramme>;
  let refusedVisits: Model<ReferralVisit>;
  let refusedProgrammes: Model<ReferralProgramme>;
  let users: Model<User>;
  let refusedUsers: Model<User>;
  /* #6467 Part 6: the stores the funnel writes reach. */
  let funnelDays: Model<ReferralFunnelDay>;
  let linkOpens: Model<ReferralLinkOpen>;
  let codeEntries: Model<ReferralCodeEntry>;
  let refusedFunnelDays: Model<ReferralFunnelDay>;
  let refusedLinkOpens: Model<ReferralLinkOpen>;
  let refusedCodeEntries: Model<ReferralCodeEntry>;

  beforeAll(async () => {
    jest.setTimeout(60_000);
    connection = await mongoose
      .createConnection(
        localMongoDatabaseUri(
          uri!,
          `referral_port_${process.pid}_${Date.now()}`,
        ),
        { autoIndex: false, autoCreate: false, monitorCommands: true },
      )
      .asPromise();
    visits = connection.model(ReferralVisit.name, ReferralVisitSchema);
    programmes = connection.model(
      ReferralProgramme.name,
      ReferralProgrammeSchema,
    );
    users = connection.model(User.name, UserSchema);
    funnelDays = connection.model(
      ReferralFunnelDay.name,
      ReferralFunnelDaySchema,
    );
    linkOpens = connection.model(ReferralLinkOpen.name, ReferralLinkOpenSchema);
    codeEntries = connection.model(
      ReferralCodeEntry.name,
      ReferralCodeEntrySchema,
    );
    for (const model of [
      visits,
      programmes,
      users,
      funnelDays,
      linkOpens,
      codeEntries,
    ] as Model<unknown>[]) {
      await model.createCollection();
      await model.createIndexes();
    }
    await createFailingView(
      connection,
      'referralvisits',
      'referralvisits_refused',
    );
    await createFailingView(
      connection,
      'referralprogrammes',
      'referralprogrammes_refused',
    );
    await createFailingView(connection, 'users', 'users_refused');
    refusedUsers = connection.model('RefusedUser', UserSchema, 'users_refused');
    refusedVisits = connection.model(
      'RefusedReferralVisit',
      ReferralVisitSchema,
      'referralvisits_refused',
    );
    refusedProgrammes = connection.model(
      'RefusedReferralProgramme',
      ReferralProgrammeSchema,
      'referralprogrammes_refused',
    );
    for (const name of [
      'referralfunneldays',
      'referrallinkopens',
      'referralcodeentries',
    ]) {
      await createFailingView(connection, name, `${name}_refused`);
    }
    refusedFunnelDays = connection.model(
      'RefusedReferralFunnelDay',
      ReferralFunnelDaySchema,
      'referralfunneldays_refused',
    );
    refusedLinkOpens = connection.model(
      'RefusedReferralLinkOpen',
      ReferralLinkOpenSchema,
      'referrallinkopens_refused',
    );
    refusedCodeEntries = connection.model(
      'RefusedReferralCodeEntry',
      ReferralCodeEntrySchema,
      'referralcodeentries_refused',
    );
  });

  const stored = (model: Model<unknown>) => async () =>
    (await model.collection
      .find({})
      .sort({ _id: 1 })
      .toArray()) as unknown as Array<
      Record<string, unknown> & { _id: Types.ObjectId }
    >;

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  describeReferralPortContract('mongo', {
    port: () =>
      new MongoReferralAdapter(
        visits,
        programmes,
        users,
        funnelDays,
        linkOpens,
        codeEntries,
      ),
    brokenPort: () =>
      new MongoReferralAdapter(
        refusedVisits,
        refusedProgrammes,
        refusedUsers,
        refusedFunnelDays,
        refusedLinkOpens,
        refusedCodeEntries,
      ),
    withoutProgramme: () => new MongoReferralAdapter(visits),
    withoutUsers: () => new MongoReferralAdapter(visits, programmes),
    reset: async () => {
      for (const model of [
        visits,
        programmes,
        users,
        funnelDays,
        linkOpens,
        codeEntries,
      ] as Model<unknown>[]) {
        await model.collection.deleteMany({});
      }
    },
    seedVisits: async (rows) => {
      await visits.collection.insertMany(rows);
    },
    seedProgrammes: async (rows) => {
      await programmes.collection.insertMany(rows);
    },
    seedUsers: async (rows) => {
      await users.collection.insertMany(rows);
    },
    storedVisits: async () =>
      (await visits.collection.find({}).sort({ _id: 1 }).toArray()).map(
        ({ updatedAt: _stamp, ...row }) => row as Row,
      ),
    storedUsers: async () =>
      (await users.collection.find({}).sort({ _id: 1 }).toArray()).map(
        ({ updatedAt: _stamp, ...row }) => row as Row,
      ),
    storedFunnelDays: async () => stored(funnelDays as Model<unknown>)(),
    storedLinkOpens: async () => stored(linkOpens as Model<unknown>)(),
    storedCodeEntries: async () => stored(codeEntries as Model<unknown>)(),
  });

  it('reads the collections the schemas name, with their unique fences', async () => {
    expect(visits.collection.name).toBe('referralvisits');
    expect(programmes.collection.name).toBe('referralprogrammes');
    const indexes = await visits.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'referral_visit_view_code',
          unique: true,
        }),
      ]),
    );
  });

  it('sends the commands the helpers and the service sent before the move', async () => {
    const member = new Types.ObjectId('646704a00000000000000100');
    const seen: Record<string, unknown>[] = [];
    const listen = (event: {
      commandName: string;
      command: Record<string, unknown>;
    }) => {
      if (['find', 'distinct'].includes(event.commandName)) {
        const { find, distinct, filter, key, query, projection, limit } =
          event.command;
        seen.push(
          Object.fromEntries(
            Object.entries({
              find,
              distinct,
              filter,
              key,
              query,
              projection,
              limit,
            }).filter(([, value]) => value !== undefined),
          ),
        );
      }
    };
    const port = new MongoReferralAdapter(visits, programmes);
    connection.on('commandStarted', listen);
    try {
      await port.findVisitsConvertedBy(member);
      await port.findAnonymousVisitsOfView('view-a');
      await port.listConvertedMemberIds();
      await port.readProgrammePayoutHold();
    } finally {
      connection.off('commandStarted', listen);
    }
    expect(seen).toStrictEqual([
      { find: 'referralvisits', filter: { converted_user_id: member } },
      {
        find: 'referralvisits',
        filter: { converted_user_id: { $exists: false }, view_id: 'view-a' },
      },
      {
        distinct: 'referralvisits',
        key: 'converted_user_id',
        query: { converted_user_id: { $exists: true } },
      },
      {
        find: 'referralprogrammes',
        filter: {},
        projection: { referral_bonus_paused: 1 },
        limit: 1,
      },
    ]);
  });

  /*
   * #6467 Part 6. The shapes below are the write commands main sent before
   * the move, as the recordings hold them (referral-funnel 01, 02, 07 and
   * 20, user-p7b-routes 210). Mongoose's own timestamp fields are left out: they
   * carry the clock, and the recordings pin them call for call.
   */
  it('sends the write commands the helpers sent before the move', async () => {
    const at = new Date('2099-01-15T17:30:00.000Z');
    const expiry = new Date('2099-04-15T17:30:00.000Z');
    const member = new Types.ObjectId('646706a00000000000000100');
    await visits.collection.insertOne({
      converted_user_id: member,
      referral_code: 'P6LINKED',
      steps_reached: [],
      trail: [],
      view_id: 'view-linked',
    });
    const withoutClock = (doc: unknown): unknown => {
      if (!doc || typeof doc !== 'object' || doc instanceof Date) return doc;
      if (doc instanceof Types.ObjectId || Array.isArray(doc)) return doc;
      return Object.fromEntries(
        Object.entries(doc as Record<string, unknown>)
          .filter(([key]) => !['createdAt', 'updatedAt', '_id'].includes(key))
          .map(([key, value]) => [key, withoutClock(value)])
          .filter(
            ([, value]) =>
              !(
                value &&
                typeof value === 'object' &&
                !(value instanceof Date) &&
                !(value instanceof Types.ObjectId) &&
                !Array.isArray(value) &&
                Object.keys(value).length === 0
              ),
          ),
      );
    };
    const seen: Record<string, unknown>[] = [];
    const listen = (event: {
      commandName: string;
      command: Record<string, unknown>;
    }) => {
      const c = event.command;
      if (event.commandName === 'findAndModify') {
        seen.push({
          op: 'findAndModify',
          collection: c.findAndModify,
          filter: c.query,
          update: withoutClock(c.update),
          upsert: c.upsert === true,
          returnDocument: c.new === true ? 'after' : 'before',
        });
      } else if (event.commandName === 'update') {
        for (const u of c.updates as Record<string, unknown>[]) {
          seen.push({
            op: 'update',
            collection: c.update,
            filter: u.q,
            update: withoutClock(u.u),
            upsert: u.upsert === true,
            multi: u.multi === true,
          });
        }
      } else if (event.commandName === 'insert') {
        for (const d of c.documents as Record<string, unknown>[]) {
          seen.push({
            op: 'insert',
            collection: c.insert,
            document: withoutClock(d),
          });
        }
      }
    };
    const port = new MongoReferralAdapter(
      visits,
      programmes,
      undefined,
      funnelDays,
      linkOpens,
      codeEntries,
    );
    const visitor = {
      expires_at: expiry,
      first_seen_at: at,
      link_shape: 'ref',
    };
    connection.on('commandStarted', listen);
    try {
      await port.writeVisitStep({
        key: { referral_code: 'P6VISIT', view_id: 'view-new' },
        step: 'link_opened',
        consent_granted: true,
        device: 'android',
        at,
        trailCap: 50,
        visitor,
      });
      await port.writeVisitStep({
        key: { referral_code: 'P6LINKED', view_id: 'view-linked' },
        step: 'signup_started',
        consent_granted: false,
        device: 'ios',
        at,
        trailCap: null,
        visitor,
      });
      await port.countFunnelStep({
        consent_granted: true,
        day: '2099-01-16',
        device: 'android',
        step: 'link_opened',
      });
      /* #6467 Part 7's methods now send the member-step writes. */
      await port.addConvertedVisitStep(member, 'phone_verified', at);
      await port.appendConsentedConvertedTrail(
        member,
        { at, step: 'phone_verified' },
        50,
      );
      await port.recordLinkOpen({
        referral_code: 'P6VISIT',
        link_shape: 'ref',
        resolved: true,
        expires_at: expiry,
      });
      await port.recordCodeEntry({
        resolved_inviter_id: null,
        source: 'named_after',
        typed: 'ZZZZZZ',
        user_id: member,
      });
    } finally {
      connection.off('commandStarted', listen);
    }
    const trailEntry = (step: string) => ({
      trail: { $each: [{ step, at }], $slice: -50 },
    });
    /* The driver's command objects compare as plain JSON. */
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
    expect(plain(seen)).toStrictEqual(
      plain([
        {
          op: 'findAndModify',
          collection: 'referralvisits',
          filter: {
            referral_code: 'P6VISIT',
            view_id: 'view-new',
            converted_user_id: { $exists: false },
          },
          update: {
            $setOnInsert: { first_seen_at: at, link_shape: 'ref', __v: 0 },
            $push: trailEntry('link_opened'),
            $set: {
              consent_granted: true,
              device: 'android',
              last_seen_at: at,
              expires_at: expiry,
            },
            $addToSet: { steps_reached: 'link_opened' },
          },
          upsert: true,
          returnDocument: 'before',
        },
        {
          op: 'findAndModify',
          collection: 'referralvisits',
          filter: {
            referral_code: 'P6LINKED',
            view_id: 'view-linked',
            converted_user_id: { $exists: false },
          },
          update: {
            $setOnInsert: {
              first_seen_at: at,
              link_shape: 'ref',
              __v: 0,
              trail: [],
            },
            $set: {
              consent_granted: false,
              device: 'ios',
              last_seen_at: at,
              expires_at: expiry,
            },
            $addToSet: { steps_reached: 'signup_started' },
          },
          upsert: true,
          returnDocument: 'before',
        },
        {
          op: 'findAndModify',
          collection: 'referralvisits',
          filter: {
            referral_code: 'P6LINKED',
            view_id: 'view-linked',
            converted_user_id: { $exists: true },
          },
          update: {
            $set: { consent_granted: false, device: 'ios', last_seen_at: at },
            $addToSet: { steps_reached: 'signup_started' },
          },
          upsert: false,
          returnDocument: 'before',
        },
        {
          op: 'update',
          collection: 'referralfunneldays',
          filter: {
            consent_granted: true,
            day: '2099-01-16',
            device: 'android',
            step: 'link_opened',
          },
          update: { $setOnInsert: { __v: 0 }, $inc: { count: 1 } },
          upsert: true,
          multi: false,
        },
        {
          op: 'update',
          collection: 'referralvisits',
          filter: { converted_user_id: member },
          update: {
            $set: { last_seen_at: at },
            $addToSet: { steps_reached: 'phone_verified' },
          },
          upsert: false,
          multi: true,
        },
        {
          op: 'update',
          collection: 'referralvisits',
          filter: { consent_granted: true, converted_user_id: member },
          update: { $push: trailEntry('phone_verified') },
          upsert: false,
          multi: true,
        },
        {
          op: 'insert',
          collection: 'referrallinkopens',
          document: {
            referral_code: 'P6VISIT',
            link_shape: 'ref',
            resolved: true,
            expires_at: expiry,
            __v: 0,
          },
        },
        {
          op: 'insert',
          collection: 'referralcodeentries',
          document: {
            user_id: member,
            typed: 'ZZZZZZ',
            source: 'named_after',
            __v: 0,
          },
        },
      ]),
    );
  });

  it('sends the writes the helpers and the service sent before the move', async () => {
    const member = new Types.ObjectId('646704a00000000000000100');
    const at = new Date('2099-01-09T03:00:00.000Z');
    const joinedAt = new Date('2099-01-05T03:00:00.000Z');
    const seen: Record<string, unknown>[] = [];
    const listen = (event: {
      commandName: string;
      command: Record<string, unknown>;
    }) => {
      if (event.commandName === 'update') {
        const [one, ...rest] = event.command.updates as Record<
          string,
          unknown
        >[];
        seen.push({
          update: event.command.update,
          count: 1 + rest.length,
          q: one.q,
          u: plain(one.u),
          multi: one.multi,
          upsert: one.upsert,
        });
      }
      if (event.commandName === 'delete') {
        const [one, ...rest] = event.command.deletes as Record<
          string,
          unknown
        >[];
        seen.push({
          delete: event.command.delete,
          count: 1 + rest.length,
          q: one.q,
          limit: one.limit,
        });
      }
    };
    const port = new MongoReferralAdapter(visits, programmes);
    connection.on('commandStarted', listen);
    try {
      await port.addConvertedVisitStep(member, 'phone_verified', at);
      await port.appendConsentedConvertedTrail(
        member,
        { at, step: 'phone_verified' },
        50,
      );
      await port.convertAnonymousVisitsOfView({
        viewId: 'view-a',
        memberId: member,
        joinedAt,
        at,
      });
      await port.deleteAnonymousVisitsOfView('view-a');
      await port.deleteVisitsConvertedBy(member);
    } finally {
      connection.off('commandStarted', listen);
    }
    const stamp = { updatedAt: expect.any(Date) };
    expect(seen).toStrictEqual([
      {
        update: 'referralvisits',
        count: 1,
        q: { converted_user_id: member },
        u: {
          $addToSet: { steps_reached: 'phone_verified' },
          $set: { last_seen_at: at, ...stamp },
        },
        multi: true,
        upsert: undefined,
      },
      {
        update: 'referralvisits',
        count: 1,
        q: { consent_granted: true, converted_user_id: member },
        u: {
          $push: {
            trail: { $each: [{ step: 'phone_verified', at }], $slice: -50 },
          },
          $set: stamp,
        },
        multi: true,
        upsert: undefined,
      },
      {
        update: 'referralvisits',
        count: 1,
        q: {
          converted_user_id: { $exists: false },
          first_seen_at: { $lte: joinedAt },
          view_id: 'view-a',
        },
        u: {
          $addToSet: { steps_reached: 'signup_completed' },
          $set: { converted_at: at, converted_user_id: member, ...stamp },
          $unset: { expires_at: '' },
        },
        multi: true,
        upsert: undefined,
      },
      {
        delete: 'referralvisits',
        count: 1,
        q: { converted_user_id: { $exists: false }, view_id: 'view-a' },
        limit: 0,
      },
      {
        delete: 'referralvisits',
        count: 1,
        q: { converted_user_id: member },
        limit: 0,
      },
    ]);
  });

  it('stamps updatedAt on the rows a write changes and on no other', async () => {
    const member = new Types.ObjectId('646704a00000000000000100');
    const other = new Types.ObjectId('646704a00000000000000200');
    const mine = new Types.ObjectId('646704a00000000000000901');
    const theirs = new Types.ObjectId('646704a00000000000000902');
    const anonymous = new Types.ObjectId('646704a00000000000000903');
    await visits.collection.deleteMany({});
    await visits.collection.insertMany([
      {
        _id: mine,
        view_id: 'v1',
        referral_code: 'P7STAMP1',
        consent_granted: true,
        converted_user_id: member,
      },
      {
        _id: theirs,
        view_id: 'v2',
        referral_code: 'P7STAMP2',
        consent_granted: true,
        converted_user_id: other,
      },
      {
        _id: anonymous,
        view_id: 'v1',
        referral_code: 'P7STAMP3',
        first_seen_at: new Date('2099-01-01T00:00:00.000Z'),
      },
    ]);
    const port = new MongoReferralAdapter(visits, programmes);
    const stamped = async () =>
      (await visits.collection.find({}).sort({ _id: 1 }).toArray()).map(
        (row) => [String(row._id), row.updatedAt instanceof Date],
      );

    await port.addConvertedVisitStep(
      member,
      'phone_verified',
      new Date('2099-01-09T00:00:00.000Z'),
    );
    expect(await stamped()).toStrictEqual([
      [String(mine), true],
      [String(theirs), false],
      [String(anonymous), false],
    ]);

    await visits.collection.updateMany({}, { $unset: { updatedAt: '' } });
    await port.appendConsentedConvertedTrail(
      member,
      { at: new Date('2099-01-09T00:00:00.000Z'), step: 'phone_verified' },
      50,
    );
    expect(await stamped()).toStrictEqual([
      [String(mine), true],
      [String(theirs), false],
      [String(anonymous), false],
    ]);

    await visits.collection.updateMany({}, { $unset: { updatedAt: '' } });
    await port.convertAnonymousVisitsOfView({
      viewId: 'v1',
      memberId: member,
      joinedAt: new Date('2099-01-05T00:00:00.000Z'),
      at: new Date('2099-01-06T00:00:00.000Z'),
    });
    expect(await stamped()).toStrictEqual([
      [String(mine), false],
      [String(theirs), false],
      [String(anonymous), true],
    ]);
  });

  it('writes members to the users collection, behind its referral code fence', async () => {
    expect(users.collection.name).toBe('users');
    const indexes = await users.collection.indexes();
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'uniq_user_referral_code',
          unique: true,
          partialFilterExpression: {
            referral_code: { $type: 'string', $gt: '' },
          },
        }),
      ]),
    );
  });

  it('sends the code allocation write the helper sent before the move', async () => {
    const member = new Types.ObjectId('646704a00000000000000021');
    const seen: Record<string, unknown>[] = [];
    const listen = (event: {
      commandName: string;
      command: Record<string, unknown>;
    }) => {
      if (event.commandName === 'update') {
        const [one, ...rest] = event.command.updates as Record<
          string,
          unknown
        >[];
        seen.push({
          update: event.command.update,
          count: 1 + rest.length,
          q: plain(one.q),
          u: plain(one.u),
          multi: one.multi,
          upsert: one.upsert,
        });
      }
    };
    await users.collection.deleteMany({});
    const port = new MongoReferralAdapter(visits, programmes, users);
    connection.on('commandStarted', listen);
    try {
      await port.setReferralCodeIfUnset(member, 'P8WIRE');
    } finally {
      connection.off('commandStarted', listen);
    }
    expect(seen).toStrictEqual([
      {
        update: 'users',
        count: 1,
        q: {
          _id: member,
          $or: [
            { referral_code: { $exists: false } },
            { referral_code: null },
            { referral_code: '' },
          ],
        },
        u: { $set: { referral_code: 'P8WIRE', updatedAt: expect.any(Date) } },
        multi: undefined,
        upsert: undefined,
      },
    ]);
  });

  it('stamps updatedAt on the member a code is given to and on no other', async () => {
    const mine = new Types.ObjectId('646704a00000000000000031');
    const theirs = new Types.ObjectId('646704a00000000000000032');
    await users.collection.deleteMany({});
    await users.collection.insertMany([
      { _id: mine, id_firebase: 'p8-stamp-31' },
      { _id: theirs, id_firebase: 'p8-stamp-32', referral_code: 'P8HELD' },
    ]);
    const port = new MongoReferralAdapter(visits, programmes, users);

    await port.setReferralCodeIfUnset(mine, 'P8STMP');
    await port.setReferralCodeIfUnset(theirs, 'P8STMQ');

    expect(
      (await users.collection.find({}).sort({ _id: 1 }).toArray()).map(
        (row) => [String(row._id), row.updatedAt instanceof Date],
      ),
    ).toStrictEqual([
      [String(mine), true],
      [String(theirs), false],
    ]);
    await users.collection.deleteMany({});
  });

  it.each([
    ['code 11001', { code: 11001 }],
    ['a duplicate inside writeErrors', { writeErrors: [{ code: 11000 }] }],
    ['code 11000 as text', { code: '11000' }],
  ])(
    'rejects with %s unchanged, as the helper read only code 11000 before the move',
    async (_label, shape) => {
      const refusal = Object.assign(new Error('E11000-like'), shape);
      const updateOne = jest.fn(async () => {
        throw refusal;
      });
      const port = MongoReferralAdapter.over({ userModel: { updateOne } });

      await expect(
        port.setReferralCodeIfUnset(
          new Types.ObjectId('646704a00000000000000021'),
          'P8EDGE',
        ),
      ).rejects.toBe(refusal);
      expect(updateOne).toHaveBeenCalledTimes(1);
    },
  );
});
