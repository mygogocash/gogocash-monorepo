import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import { describeRejectionReasonPortContract } from './rejection-reason.port.contract';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo(
  'MongoRejectionReasonAdapter on a real MongoDB (#6398 Part 3)',
  () => {
    jest.setTimeout(120_000);
    const database = `rejection_reason_6398_${process.pid}_${Date.now()}`;
    let connection: Connection;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let unmapped: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let maps: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let brokenUnmapped: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let brokenMaps: any;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      unmapped = connection.model(
        UnmappedRejectionNote.name,
        UnmappedRejectionNoteSchema,
      );
      maps = connection.model(
        RejectionReasonNoteMap.name,
        RejectionReasonNoteMapSchema,
      );
      await unmapped.createCollection();
      await maps.createCollection();
      await createFailingView(
        connection,
        unmapped.collection.name,
        'unmapped_rejection_notes_failing',
      );
      await createFailingView(
        connection,
        maps.collection.name,
        'rejection_reason_note_maps_failing',
      );
      brokenUnmapped = connection.model(
        `${UnmappedRejectionNote.name}Failing`,
        UnmappedRejectionNoteSchema,
        'unmapped_rejection_notes_failing',
      ) as never;
      brokenMaps = connection.model(
        `${RejectionReasonNoteMap.name}Failing`,
        RejectionReasonNoteMapSchema,
        'rejection_reason_note_maps_failing',
      ) as never;
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    describeRejectionReasonPortContract('MongoDB', () => ({
      port: () =>
        new MongoRejectionReasonAdapter(unmapped as never, maps as never),
      reset: async () => {
        await unmapped.deleteMany({});
        await maps.deleteMany({});
      },
      seedUnmapped: async (rows) => {
        if (rows.length > 0) {
          await connection
            .collection(unmapped.collection.name)
            .insertMany(rows);
        }
      },
      seedMaps: async (rows) => {
        if (rows.length > 0) {
          await connection.collection(maps.collection.name).insertMany(rows);
        }
      },
      unmapped: async () =>
        connection.collection(unmapped.collection.name).find().toArray(),
      maps: async () =>
        connection.collection(maps.collection.name).find().toArray(),
      brokenPort: () =>
        new MongoRejectionReasonAdapter(
          brokenUnmapped as never,
          brokenMaps as never,
        ),
    }));
  },
);
