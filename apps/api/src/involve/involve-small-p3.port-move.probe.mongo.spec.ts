import { readFileSync } from 'node:fs';
import path from 'node:path';

import mongoose, { type Connection, type Model } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { InvolveMintQuotaService } from './involve-mint-quota.service';
import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import { RejectionReasonService } from './rejection-reason.service';
import { Deeplink, DeeplinkSchema } from './schemas/deeplink.schema';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from './schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from './schemas/unmapped-rejection-note.schema';

/**
 * #6398 Part 3: parity probe after the port move. Each scenario prints its
 * outcome so an all-error run cannot masquerade as a match.
 */
const RECORDINGS = path.join(
  __dirname,
  '../test-support/recorded/involve-small-p3',
);

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

describeLocalMongo('involve small p3 port-move probe (#6398 Part 3)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let unmapped: Model<UnmappedRejectionNote>;
  let maps: Model<RejectionReasonNoteMap>;
  let deeplinks: Model<Deeplink>;

  beforeAll(async () => {
    const database = `involve_small_p3_probe_${process.pid}_${Date.now()}`;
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
    deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
    await Promise.all([
      unmapped.createCollection(),
      maps.createCollection(),
      deeplinks.createCollection(),
    ]);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
  });

  const outcomes: string[] = [];

  afterAll(() => {
    // Printed for the probe receipt when a scenario fails silently.
    for (const line of outcomes) process.stdout.write(`${line}\n`);
  });

  it('01-load-overrides-empty matches the recording', async () => {
    await maps.deleteMany({});
    const recording = JSON.parse(
      readFileSync(
        path.join(RECORDINGS, '01-load-overrides-empty.json'),
        'utf8',
      ),
    );
    const service = new RejectionReasonService(
      new MongoRejectionReasonAdapter(unmapped as never, maps as never),
    );
    const result = await service.loadOverrides();
    outcomes.push(`01 loadOverrides => ${JSON.stringify(result)}`);
    expect(result).toEqual(recording.output.result);
  });

  it('04-stamp-known-note matches the recording', async () => {
    await unmapped.deleteMany({});
    const recording = JSON.parse(
      readFileSync(path.join(RECORDINGS, '04-stamp-known-note.json'), 'utf8'),
    );
    const service = new RejectionReasonService(
      new MongoRejectionReasonAdapter(unmapped as never, maps as never),
    );
    const conversion: Record<string, unknown> = {
      conversion_id: 7001,
      conversion_status: 'rejected',
      affiliate_remarks: 'Not match with advertiser report',
    };
    await service.stampAndQueue(conversion);
    outcomes.push(
      `04 stampAndQueue => ${JSON.stringify({
        rejection_reason_type: conversion.rejection_reason_type,
      })}`,
    );
    expect({ rejection_reason_type: conversion.rejection_reason_type }).toEqual(
      recording.output.result,
    );
  });

  it('23-quota-snapshot-empty matches the recording', async () => {
    await deeplinks.deleteMany({});
    delete process.env.INVOLVE_MINT_QUOTA_CAP;
    const recording = JSON.parse(
      readFileSync(
        path.join(RECORDINGS, '23-quota-snapshot-empty.json'),
        'utf8',
      ),
    );
    const service = new InvolveMintQuotaService(
      new MongoInvolveMintQuotaAdapter(deeplinks as never),
      { dispatch: jest.fn() } as never,
    );
    const snapshot = await service.snapshot();
    outcomes.push(`23 snapshot => used=${snapshot.used} cap=${snapshot.cap}`);
    expect(snapshot.used).toBe(
      (recording.output.result as { used: number }).used,
    );
    expect(snapshot.cap).toBe((recording.output.result as { cap: number }).cap);
  });
});
