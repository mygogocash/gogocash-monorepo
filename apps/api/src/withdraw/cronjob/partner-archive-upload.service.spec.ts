import type { Connection } from 'mongoose';
import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import type { PartnerArchiveStore } from './partner-archive-storage';
import { PartnerArchiveUploadService } from './partner-archive-upload.service';
import {
  archiveSha256,
  serializeArchiveRows,
  toArchiveRows,
} from './partner-reread-archive';

/**
 * #3110 slice 2: the monthly job stores last month once, reads it back and
 * checks it. Fixtures carry a member id and a planted secret; no log may hold
 * either one, and no log may hold a web address.
 */
const MEMBER = '65f0c0ffee0000000000abcd';
const PLANTED = 'SECRET-DO-NOT-LOG';
const BUCKET = 'gogocash-partner-archive';
const KEY = 'partner-reread-archive/2026-10.ndjson';
// 22:15 UTC on 1 Nov is 05:15 on 2 Nov in Bangkok; the month archived is 2026-10.
const NOW = new Date('2026-11-01T22:15:00.000Z');

type Doc = Record<string, unknown>;
type Fixture = Partial<
  Record<'conversions' | 'tracking_taps' | 'missionorders', Doc[]>
>;

const MONTH: Fixture = {
  conversions: [
    {
      _id: 'c1',
      user_id: MEMBER,
      conversion_id: 9001,
      offer_id: 77,
      conversion_status: 'approved',
      source: 'involve',
      datetime_conversion: new Date('2026-10-03T04:05:06.000Z'),
      currency: 'THB',
      sale_amount: 1200.5,
      payout: 36,
    },
  ],
  tracking_taps: [
    {
      _id: 't1',
      user_id: MEMBER,
      partner: 'involve',
      result: 'success',
      occurred_at: new Date('2026-10-02T00:00:00.000Z'),
    },
  ],
  missionorders: [
    {
      _id: 'm1',
      user_id: MEMBER,
      status: 'under_review',
      purchase_date: new Date('2026-10-01T10:00:00.000Z'),
    },
  ],
};

/** The file the job must build for these collections, as the job serializes it. */
function bodyOf(docs: Fixture): string {
  return serializeArchiveRows(
    toArchiveRows('2026-10', {
      conversions: docs.conversions ?? [],
      taps: docs.tracking_taps ?? [],
      claims: docs.missionorders ?? [],
    }),
  );
}

const ON_ENV: NodeJS.ProcessEnv = {
  PARTNER_ARCHIVE_UPLOAD_ENABLED: '1',
  PARTNER_ARCHIVE_R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  PARTNER_ARCHIVE_R2_ACCESS_KEY_ID: 'AKIA-FAKE-ACCESS-KEY',
  PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY: PLANTED,
  PARTNER_ARCHIVE_R2_BUCKET: BUCKET,
};

function envWithout(name: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...ON_ENV };
  delete env[name];
  return env;
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** The fake connection. Each `collection()` call is recorded, so a test can tell whether anything was read. */
function fakeConnection(collections: Fixture = MONTH) {
  const reads: string[] = [];
  const db = {
    collection: (name: string) => {
      reads.push(name);
      return {
        find: () => ({
          sort: () => ({
            limit: () => ({
              toArray: async () => collections[name as keyof Fixture] ?? [],
            }),
          }),
        }),
      };
    },
  };
  return { connection: { db } as unknown as Connection, reads };
}

type Put = { key: string; body: string; sha256: string };

/** An in-memory bucket. `failPuts` fails the first N puts; `readBack` changes what a download returns. */
function fakeStore(
  options: {
    stored?: Map<string, string>;
    failPuts?: number;
    readBack?: (key: string, stored: string) => string;
  } = {},
) {
  const objects = new Map(options.stored ?? []);
  const puts: Put[] = [];
  const gets: string[] = [];
  let failuresLeft = options.failPuts ?? 0;
  const store: PartnerArchiveStore = {
    exists: async (key) => objects.has(key),
    put: async (key, body, sha256) => {
      puts.push({ key, body, sha256 });
      if (failuresLeft > 0) {
        failuresLeft -= 1;
        throw new Error('put refused');
      }
      objects.set(key, body);
    },
    getText: async (key) => {
      gets.push(key);
      const stored = objects.get(key);
      if (stored === undefined) throw new Error('no such object');
      return options.readBack ? options.readBack(key, stored) : stored;
    },
  };
  return { store, puts, gets };
}

type BuildOptions = {
  collections?: Fixture;
  stored?: Map<string, string>;
  failPuts?: number;
  readBack?: (key: string, stored: string) => string;
};

/** Every logger spy of the current test, so the afterEach can read what was written. */
let loggerSpies: jest.SpyInstance[] = [];

function build(options: BuildOptions = {}) {
  const { connection, reads } = fakeConnection(options.collections);
  const { store, puts, gets } = fakeStore(options);
  const factory = jest.fn(() => store);
  const dispatch = jest.fn().mockResolvedValue(undefined);
  const service = new PartnerArchiveUploadService(
    connection,
    { dispatch } as unknown as OpsAlertService,
    factory,
  );
  const waitBeforeRetry = jest
    .spyOn(service, 'waitBeforeRetry')
    .mockResolvedValue(undefined);
  const log = jest
    .spyOn(service['logger'], 'log')
    .mockImplementation(() => undefined);
  const warn = jest
    .spyOn(service['logger'], 'warn')
    .mockImplementation(() => undefined);
  const error = jest
    .spyOn(service['logger'], 'error')
    .mockImplementation(() => undefined);
  loggerSpies = [log, warn, error];
  return {
    service,
    dispatch,
    factory,
    reads,
    puts,
    gets,
    waitBeforeRetry,
    log,
    warn,
  };
}

afterEach(() => {
  const written = loggerSpies
    .flatMap((spy) => spy.mock.calls.flat())
    .map(String)
    .join('\n');
  expect(written).not.toContain(MEMBER);
  expect(written).not.toContain(PLANTED);
  expect(written).not.toContain('http');
  loggerSpies = [];
});

describe('PartnerArchiveUploadService (#3110 slice 2)', () => {
  it('given the switch is off > then nothing is read, stored or sent', async () => {
    const run = build();
    const env: NodeJS.ProcessEnv = {
      ...ON_ENV,
      PARTNER_ARCHIVE_UPLOAD_ENABLED: undefined,
    };

    await expect(run.service.archivePreviousMonth(NOW, env)).resolves.toEqual({
      kind: 'disabled',
    });
    expect(run.factory).not.toHaveBeenCalled();
    expect(run.reads).toEqual([]);
    expect(run.puts).toEqual([]);
    expect(run.dispatch).not.toHaveBeenCalled();
  });

  it('given the switch is on and a setting is missing > then it reads nothing, stores nothing, warns with names only and alerts once', async () => {
    const run = build();

    await expect(
      run.service.archivePreviousMonth(
        NOW,
        envWithout('PARTNER_ARCHIVE_R2_BUCKET'),
      ),
    ).resolves.toEqual({
      kind: 'failed',
      month: '2026-10',
      reason: 'not_configured',
    });
    expect(run.factory).not.toHaveBeenCalled();
    expect(run.reads).toEqual([]);
    expect(run.puts).toEqual([]);
    expect(run.warn).toHaveBeenCalledWith(
      expect.stringContaining('PARTNER_ARCHIVE_R2_BUCKET'),
    );
    expect(run.dispatch).toHaveBeenCalledTimes(1);
    expect(run.dispatch).toHaveBeenCalledWith({
      event: 'ops.archive.partner_orders_failed',
      occurrenceId: `partner-archive:2026-10:${bangkokDayKey(NOW)}`,
      vars: {
        cohort: '2026-10',
        reason: 'not_configured',
        occurredAt: NOW.toISOString(),
      },
    });
  });

  it('given a configured bucket without this month > then it uploads once, reads it back and reports counts', async () => {
    const run = build({ collections: MONTH });
    const body = bodyOf(MONTH);

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({
      kind: 'uploaded',
      month: '2026-10',
      counts: { conversion: 1, tracking_tap: 1, claim: 1 },
    });
    expect(run.puts).toEqual([{ key: KEY, body, sha256: archiveSha256(body) }]);
    expect(run.gets).toEqual([KEY]);
    expect(run.log).toHaveBeenCalledWith(
      'partner_archive_uploaded month=2026-10 conversions=1 taps=1 claims=1',
    );
    expect(run.dispatch).not.toHaveBeenCalled();
  });

  it('given the month is already stored and reads back > then it is not rebuilt', async () => {
    const run = build({
      collections: MONTH,
      stored: new Map([[KEY, bodyOf(MONTH)]]),
    });

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({ kind: 'present', month: '2026-10' });
    expect(run.reads).toEqual([]);
    expect(run.puts).toEqual([]);
    expect(run.gets).toEqual([KEY]);
  });

  it('given the stored month does not read back > then it fails as stored_file_invalid and alerts', async () => {
    const [first] = toArchiveRows('2026-10', {
      conversions: MONTH.conversions ?? [],
      taps: [],
      claims: [],
    });
    const widened = `${JSON.stringify({ ...first, phone: '0800000000' })}\n`;
    const run = build({
      collections: MONTH,
      stored: new Map([[KEY, widened]]),
    });

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({
      kind: 'failed',
      month: '2026-10',
      reason: 'stored_file_invalid',
    });
    expect(run.puts).toEqual([]);
    expect(run.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        vars: expect.objectContaining({ reason: 'stored_file_invalid' }),
      }),
    );
  });

  it('given two failed uploads > then the third attempt stores it', async () => {
    const run = build({ collections: MONTH, failPuts: 2 });

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({
      kind: 'uploaded',
      month: '2026-10',
      counts: { conversion: 1, tracking_tap: 1, claim: 1 },
    });
    expect(run.puts).toHaveLength(3);
    expect(run.waitBeforeRetry.mock.calls).toEqual([[30_000], [120_000]]);
  });

  it('given three failed uploads > then it stops as upload_failed and alerts', async () => {
    const run = build({ collections: MONTH, failPuts: 3 });

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({
      kind: 'failed',
      month: '2026-10',
      reason: 'upload_failed',
    });
    expect(run.puts).toHaveLength(3);
    expect(run.gets).toEqual([]);
    expect(run.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        vars: expect.objectContaining({ reason: 'upload_failed' }),
      }),
    );
  });

  it('given the downloaded copy differs > then it fails as restore_check_failed', async () => {
    const oneRowFewer = bodyOf({ ...MONTH, missionorders: [] });
    const run = build({ collections: MONTH, readBack: () => oneRowFewer });

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({
      kind: 'failed',
      month: '2026-10',
      reason: 'restore_check_failed',
    });
    expect(run.puts).toHaveLength(1);
    expect(run.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        vars: expect.objectContaining({ reason: 'restore_check_failed' }),
      }),
    );
  });

  it('given more than 50,000 rows in a collection > then it fails as too_many_rows and stores nothing', async () => {
    const conversions = Array.from({ length: 50_001 }, (_, index) => ({
      _id: `c${index}`,
      user_id: MEMBER,
    }));
    const run = build({ collections: { ...MONTH, conversions } });

    await expect(
      run.service.archivePreviousMonth(NOW, ON_ENV),
    ).resolves.toEqual({
      kind: 'failed',
      month: '2026-10',
      reason: 'too_many_rows',
    });
    expect(run.puts).toEqual([]);
    expect(run.gets).toEqual([]);
    expect(run.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        vars: expect.objectContaining({ reason: 'too_many_rows' }),
      }),
    );
  });

  it('given the alert sender throws > then the outcome is unchanged', async () => {
    const run = build();
    run.dispatch.mockRejectedValueOnce(new Error('mail is down'));

    await expect(
      run.service.archivePreviousMonth(
        NOW,
        envWithout('PARTNER_ARCHIVE_R2_BUCKET'),
      ),
    ).resolves.toEqual({
      kind: 'failed',
      month: '2026-10',
      reason: 'not_configured',
    });
    expect(run.dispatch).toHaveBeenCalledTimes(1);
  });

  it('handleMonthlyArchive given CRON_ENABLED=false > then nothing runs', async () => {
    const savedCron = process.env.CRON_ENABLED;
    const savedSwitch = process.env.PARTNER_ARCHIVE_UPLOAD_ENABLED;
    process.env.CRON_ENABLED = 'false';
    process.env.PARTNER_ARCHIVE_UPLOAD_ENABLED = '1';
    try {
      const run = build({ collections: MONTH });
      const archive = jest.spyOn(run.service, 'archivePreviousMonth');

      await run.service.handleMonthlyArchive();

      expect(archive).not.toHaveBeenCalled();
      expect(run.factory).not.toHaveBeenCalled();
      expect(run.reads).toEqual([]);
    } finally {
      restoreEnv('CRON_ENABLED', savedCron);
      restoreEnv('PARTNER_ARCHIVE_UPLOAD_ENABLED', savedSwitch);
    }
  });
});
