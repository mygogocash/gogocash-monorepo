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

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;

describeMongo('MongoReferralAdapter on a real replica set', () => {
  let connection: Connection;
  let visits: Model<ReferralVisit>;
  let programmes: Model<ReferralProgramme>;
  let refusedVisits: Model<ReferralVisit>;
  let refusedProgrammes: Model<ReferralProgramme>;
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
        funnelDays,
        linkOpens,
        codeEntries,
      ),
    brokenPort: () =>
      new MongoReferralAdapter(
        refusedVisits,
        refusedProgrammes,
        refusedFunnelDays,
        refusedLinkOpens,
        refusedCodeEntries,
      ),
    withoutProgramme: () => new MongoReferralAdapter(visits),
    reset: async () => {
      for (const model of [
        visits,
        programmes,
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
    storedVisits: async () => stored(visits as Model<unknown>)(),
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
          new: c.new === true,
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
      await port.markMemberStepReached(member, 'phone_verified', at);
      await port.appendMemberStepTrail(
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
          new: false,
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
          new: false,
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
          new: false,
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
});
