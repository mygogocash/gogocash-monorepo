import mongoose, { type Connection, type Model } from 'mongoose';

import {
  PdpaConsent,
  PdpaConsentSchema,
} from 'src/pdpa/schemas/pdpa-consent.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoPersonProfileSyncAdapter } from './person-profile-sync.mongo.adapter';
import {
  describePersonProfileSyncPortContract,
  SINCE,
  type PersonProfileStoreKind,
} from './person-profile-sync.port.contract';
import {
  commandText,
  personProfilePipelineOnMain,
} from './testing/person-profile-command';

/**
 * #6466 Part 12: the person-profile port on a REAL MongoDB replica set.
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback URI (`npm run test:mongo`).
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** The collections the aggregation joins, by the harness's kinds. */
const COLLECTION: Record<PersonProfileStoreKind, string> = {
  conversions: 'conversions',
  points: 'points',
  users: 'users',
  consents: 'pdpa-consent',
};

type StartedCommand = {
  commandName: string;
  command: Record<string, unknown>;
};

describeLocalMongo(
  'MongoPersonProfileSyncAdapter on a real MongoDB (#6466 Part 12)',
  () => {
    jest.setTimeout(120_000);
    const database = `data_access_person_profile_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let conversions: Model<Conversion>;
    let broken: Model<Conversion>;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      conversions = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as never;
      await conversions.createCollection();
      await conversions.createIndexes();
      for (const name of ['points', 'users', 'pdpa-consent']) {
        await connection.createCollection(name);
      }
      await createFailingView(
        connection,
        conversions.collection.name,
        'conversions_failing',
      );
      broken = connection.model(
        `${Conversion.name}Failing`,
        ConversionSchema,
        'conversions_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describePersonProfileSyncPortContract('MongoDB', () => ({
      port: () => new MongoPersonProfileSyncAdapter(conversions),
      reset: async () => {
        for (const name of Object.values(COLLECTION)) {
          await connection.collection(name).deleteMany({});
        }
      },
      store: async (kind, ...rows) => {
        await connection.collection(COLLECTION[kind]).insertMany(rows);
      },
      brokenPort: () => new MongoPersonProfileSyncAdapter(broken),
    }));

    describe('what only MongoDB can show', () => {
      // Each model as its owner's module registers it (the name is the
      // class name), so the collection is the one production writes.
      it('reads the collections the owners of conversions, points, members and PDPA consents write', () => {
        expect(conversions.collection.name).toBe('conversions');
        expect(connection.model(Point.name, PointSchema).collection.name).toBe(
          'points',
        );
        expect(connection.model(User.name, UserSchema).collection.name).toBe(
          'users',
        );
        expect(
          connection.model(PdpaConsent.name, PdpaConsentSchema).collection.name,
        ).toBe('pdpa-consent');
      });

      it('sends the one aggregate the service sent: main pipeline in the same key order, allowDiskUse true, on conversions', async () => {
        const started: StartedCommand[] = [];
        const listener = (event: StartedCommand) => {
          if (event.commandName === 'aggregate') started.push(event);
        };
        connection.getClient().on('commandStarted', listener);
        try {
          await new MongoPersonProfileSyncAdapter(conversions).activeProfiles(
            SINCE,
          );
        } finally {
          connection.getClient().off('commandStarted', listener);
        }

        expect(started).toHaveLength(1);
        const [{ command }] = started;
        expect(command.aggregate).toBe('conversions');
        expect(command.allowDiskUse).toBe(true);
        expect(commandText(command.pipeline)).toBe(
          commandText(personProfilePipelineOnMain(SINCE)),
        );
        for (const option of ['maxTimeMS', 'hint', 'collation', 'let']) {
          expect(command).not.toHaveProperty(option);
        }
      });
    });
  },
);
