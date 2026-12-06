import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import { AnalyticsModule } from './analytics.module';
import { createPostHogClient } from './create-posthog-client';
import {
  MongoPersonProfileSyncAdapter,
  PERSON_PROFILE_SYNC_PORT_PROVIDER,
} from './person-profile-sync.mongo.adapter';
import {
  PersonProfileSyncPort,
  type AggregatedProfileRow,
} from './person-profile-sync.port';
import { PersonProfileSyncService } from './person-profile-sync.service';

jest.mock('./create-posthog-client', () => ({
  createPostHogClient: jest.fn(),
}));

/**
 * #6466 Part 12: the person-profile sync on its port. The service keeps the
 * 90-day window and every decision after the read; the read is the port's.
 */
const mockCreatePostHogClient = createPostHogClient as jest.MockedFunction<
  typeof createPostHogClient
>;

const NOW = new Date('2026-11-30T05:00:00.000Z');
const SINCE = new Date('2026-09-01T05:00:00.000Z');

const row = (n: number): AggregatedProfileRow => ({
  _id: new Types.ObjectId(`6466c5${n.toString(16).padStart(18, '0')}`),
  approved_conversion_count_90d: 1,
  approved_cashback_90d: 10,
  last_approved_conversion_at: new Date('2026-11-20T05:00:00.000Z'),
  lifetime_points: 0,
});

class StubPort extends PersonProfileSyncPort {
  readonly asked: Date[] = [];
  answer: Promise<AggregatedProfileRow[]> = Promise.resolve([]);

  activeProfiles(since: Date): Promise<AggregatedProfileRow[]> {
    this.asked.push(since);
    return this.answer;
  }
}

describe('PersonProfileSyncService on a stub port (#6466 Part 12)', () => {
  const client = {
    identify: jest.fn(),
    flush: jest.fn(async () => undefined),
    shutdown: jest.fn(async () => undefined),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockCreatePostHogClient.mockReturnValue(client as never);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('asks the port once for members since exactly 90 days before the time given, and answers its rows as they came', async () => {
    const port = new StubPort();
    const rows = [row(1), row(2)];
    port.answer = Promise.resolve(rows);

    const answer = await new PersonProfileSyncService(
      port,
    ).aggregateActiveProfiles(NOW);

    expect(port.asked).toEqual([SINCE]);
    expect(answer).toBe(rows);
  });

  it('reads the clock when no time is given', async () => {
    jest.useFakeTimers({ now: NOW });
    const port = new StubPort();

    await new PersonProfileSyncService(port).aggregateActiveProfiles();

    expect(port.asked).toEqual([SINCE]);
  });

  it('identifies each row the port answers, by its member id', async () => {
    const port = new StubPort();
    port.answer = Promise.resolve([row(1), row(2)]);

    await expect(
      new PersonProfileSyncService(port).runSync(NOW),
    ).resolves.toEqual({ synced: 2 });

    expect(port.asked).toEqual([SINCE]);
    expect(
      client.identify.mock.calls.map(
        ([message]) => (message as { distinctId: string }).distinctId,
      ),
    ).toEqual([String(row(1)._id), String(row(2)._id)]);
  });

  it('hands a port failure to the caller of runSync as it came, identifies nobody, and still shuts the client down', async () => {
    const port = new StubPort();
    const failure = new Error('store down');
    port.answer = Promise.reject(failure);

    await expect(new PersonProfileSyncService(port).runSync(NOW)).rejects.toBe(
      failure,
    );

    expect(client.identify).not.toHaveBeenCalled();
    expect(client.flush).not.toHaveBeenCalled();
    expect(client.shutdown).toHaveBeenCalledWith(3_000);
  });
});

describe('person-profile sync wiring (#6466 Part 12)', () => {
  it('lists the port provider in AnalyticsModule, beside the service', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AnalyticsModule,
    ) as unknown[];
    expect(providers).toContain(PersonProfileSyncService);
    expect(providers).toContain(PERSON_PROFILE_SYNC_PORT_PROVIDER);
    expect(PERSON_PROFILE_SYNC_PORT_PROVIDER).toEqual({
      provide: PersonProfileSyncPort,
      useClass: MongoPersonProfileSyncAdapter,
    });
  });

  it('gives the service the MongoDB adapter, which reads the Conversion model and no other', async () => {
    const exec = jest.fn().mockResolvedValue([]);
    const conversionModel = {
      aggregate: jest.fn(() => ({ allowDiskUse: () => ({ exec }) })),
    };
    const moduleRef = await Test.createTestingModule({
      providers: [
        PersonProfileSyncService,
        PERSON_PROFILE_SYNC_PORT_PROVIDER,
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
      ],
    }).compile();

    const service = moduleRef.get(PersonProfileSyncService);
    expect(moduleRef.get(PersonProfileSyncPort)).toBeInstanceOf(
      MongoPersonProfileSyncAdapter,
    );

    await service.aggregateActiveProfiles(NOW);

    expect(conversionModel.aggregate).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
