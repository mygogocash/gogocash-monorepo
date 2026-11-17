import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoPlayIntegrityAdapter } from './play-integrity.mongo.adapter';
import {
  PlayIntegrityVerdictRecorder,
  type PlayIntegrityVerdictEntry,
} from './play-integrity-verdict-recorder';
import { PLAY_INTEGRITY_VERDICT_RETENTION_MS } from './schemas/play-integrity-verdict.schema';

const USER = '64b0000000000000000abcde';
const NOW = new Date('2026-09-26T10:00:00.000Z');

function entry(
  overrides: Partial<PlayIntegrityVerdictEntry> = {},
): PlayIntegrityVerdictEntry {
  return {
    userId: USER,
    action: 'withdraw.bank_transfer',
    idempotencyKey: 'bank-key-0001',
    mode: 'enforce',
    outcome: 'fail',
    blocked: true,
    reasons: ['DEVICE_INTEGRITY_MISSING'],
    riskSignals: ['LICENSING_UNEVALUATED'],
    remediation: 'GET_INTEGRITY',
    clientErrorCode: undefined,
    decodeMs: 412,
    signals: {
      app_recognition: 'PLAY_RECOGNIZED',
      device_labels: ['MEETS_BASIC_INTEGRITY'],
      apps_detected: [],
      location_spoofing: [],
    },
    now: NOW,
    ...overrides,
  };
}

describe('PlayIntegrityVerdictRecorder', () => {
  let log: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    log.mockRestore();
    warn.mockRestore();
  });

  function makeRecorder(create: jest.Mock = jest.fn().mockResolvedValue({})) {
    return {
      recorder: new PlayIntegrityVerdictRecorder(
        new MongoPlayIntegrityAdapter({} as never, { create } as never),
      ),
      create,
    };
  }

  it('persists one row with a 90-day expiry', async () => {
    const { recorder, create } = makeRecorder();
    await recorder.record(entry());

    expect(create).toHaveBeenCalledTimes(1);
    const row = create.mock.calls[0][0];
    expect(row).toEqual({
      user_id: expect.any(Types.ObjectId),
      action: 'withdraw.bank_transfer',
      idempotency_key: 'bank-key-0001',
      mode: 'enforce',
      outcome: 'fail',
      blocked: true,
      reasons: ['DEVICE_INTEGRITY_MISSING'],
      risk_signals: ['LICENSING_UNEVALUATED'],
      remediation: 'GET_INTEGRITY',
      decode_ms: 412,
      signals: {
        app_recognition: 'PLAY_RECOGNIZED',
        device_labels: ['MEETS_BASIC_INTEGRITY'],
        apps_detected: [],
        location_spoofing: [],
      },
      expires_at: new Date(NOW.getTime() + PLAY_INTEGRITY_VERDICT_RETENTION_MS),
    });
    expect(String(row.user_id)).toBe(USER);
  });

  it('records the client error code when the app reported one', async () => {
    const { recorder, create } = makeRecorder();
    await recorder.record(
      entry({ outcome: 'missing', clientErrorCode: -12, signals: undefined }),
    );
    expect(create.mock.calls[0][0]).toMatchObject({
      client_error_code: -12,
      signals: { device_labels: [], apps_detected: [], location_spoofing: [] },
    });
  });

  it.each(['has spaces', 'x'.repeat(129), 'semi;colon'])(
    'given the malformed Idempotency-Key %p > then it is not stored',
    async (key) => {
      const { recorder, create } = makeRecorder();
      await recorder.record(entry({ idempotencyKey: key }));
      expect(create.mock.calls[0][0]).not.toHaveProperty('idempotency_key');
    },
  );

  it('logs one structured event with a masked member reference only', async () => {
    const { recorder } = makeRecorder();
    await recorder.record(entry());
    expect(log).toHaveBeenCalledWith({
      event: 'play_integrity_verdict',
      action: 'withdraw.bank_transfer',
      mode: 'enforce',
      outcome: 'fail',
      blocked: true,
      reasons: ['DEVICE_INTEGRITY_MISSING'],
      risk_signals: ['LICENSING_UNEVALUATED'],
      user_ref: '...0abcde',
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain(USER);
    expect(JSON.stringify(log.mock.calls)).not.toContain('bank-key-0001');
  });

  it('given the write rejects > then resolves anyway and logs only the error class', async () => {
    const { recorder } = makeRecorder(
      jest.fn().mockRejectedValue(new Error('E11000 duplicate key secret-ish')),
    );
    await expect(recorder.record(entry())).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-ish');
  });

  it('given the model throws synchronously > then resolves anyway', async () => {
    const { recorder } = makeRecorder(
      jest.fn(() => {
        throw new TypeError('model not ready');
      }),
    );
    await expect(recorder.record(entry())).resolves.toBeUndefined();
  });

  it('given an unusable member id > then logs the event but skips the write', async () => {
    const { recorder, create } = makeRecorder();
    await expect(
      recorder.record(entry({ userId: 'not-an-object-id' })),
    ).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
  });
});
