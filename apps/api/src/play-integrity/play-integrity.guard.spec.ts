import {
  ExecutionContext,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { PlayIntegrityAction } from './play-integrity-action.decorator';
import {
  PlayIntegrityDecoder,
  type PlayIntegrityDecodeResult,
} from './play-integrity-decoder';
import {
  PLAY_INTEGRITY_UNAVAILABLE_MESSAGE,
  PLAY_INTEGRITY_UNVERIFIED_MESSAGE,
} from './play-integrity-errors';
import { PlayIntegrityGuard } from './play-integrity.guard';
import type { PlayIntegrityVerdictEntry } from './play-integrity-verdict-recorder';
import type { PlayIntegrityConsumeResult } from './play-integrity-challenge.service';

// Only the "real decoder" cases below reach googleapis; everything else fakes
// the decoder outright.
jest.mock('googleapis', () => {
  const decodeIntegrityToken = jest.fn();
  return {
    google: {
      auth: { GoogleAuth: jest.fn() },
      playintegrity: jest.fn(() => ({ v1: { decodeIntegrityToken } })),
    },
    __mocks: { decodeIntegrityToken },
  };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { __mocks: googleMocks } = require('googleapis') as {
  __mocks: { decodeIntegrityToken: jest.Mock };
};

// Obviously fake values. None of them may ever appear in a record or a log.
const USER = '64b000000000000000000001';
const NONCE = 'N'.repeat(42) + 'g';
const TOKEN = 'fake.integrity.token.header.value';
// A well-formed SHA-256 digest (32 bytes, base64url) that is not the real one.
const CERT = Buffer.alloc(32, 7).toString('base64url');

class FakeController {
  @PlayIntegrityAction('withdraw.bank_transfer')
  bankTransfer() {}

  @PlayIntegrityAction('withdraw.manual', { tokenOptional: true })
  manual() {}

  unannotated() {}
}

type HandlerName = 'bankTransfer' | 'manual' | 'unannotated';

const ENV_KEYS = [
  'PLAY_INTEGRITY_MODE',
  'PLAY_INTEGRITY_BLOCK_SIGNALS',
  'PLAY_INTEGRITY_CERT_SHA256',
  'PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON',
  'PLAY_INTEGRITY_GCP_PROJECT_ID',
] as const;

function verdict(overrides: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    requestDetails: {
      requestPackageName: 'co.gogocash.app',
      nonce: NONCE,
      timestampMillis: String(now - 2_000),
    },
    appIntegrity: {
      appRecognitionVerdict: 'PLAY_RECOGNIZED',
      packageName: 'co.gogocash.app',
      certificateSha256Digest: [CERT],
      versionCode: '91',
    },
    deviceIntegrity: {
      deviceRecognitionVerdict: [
        'MEETS_DEVICE_INTEGRITY',
        'MEETS_STRONG_INTEGRITY',
      ],
    },
    accountDetails: { appLicensingVerdict: 'LICENSED' },
    ...overrides,
  };
}

function setup(
  options: {
    handler?: HandlerName;
    headers?: Record<string, string | string[]>;
    user?: { sub?: unknown } | undefined;
    consume?: PlayIntegrityConsumeResult | Error;
    decode?: PlayIntegrityDecodeResult;
    decoder?: PlayIntegrityDecoder;
    record?: jest.Mock;
  } = {},
) {
  const consume = jest.fn(async () => {
    if (options.consume instanceof Error) throw options.consume;
    return (
      options.consume ?? {
        ok: true as const,
        challengeCreatedAt: new Date(Date.now() - 10_000),
      }
    );
  });
  const decode = jest.fn(
    async (): Promise<PlayIntegrityDecodeResult> =>
      options.decode ?? { ok: true, payload: verdict(), decodeMs: 321 },
  );
  const record = options.record ?? jest.fn().mockResolvedValue(undefined);
  const guard = new PlayIntegrityGuard(
    new Reflector(),
    { consume } as never,
    options.decoder ?? ({ decode } as never),
    { record } as never,
  );
  const request = {
    headers:
      options.headers ??
      ({
        'x-play-integrity-token': TOKEN,
        'x-play-integrity-nonce': NONCE,
        'idempotency-key': 'bank-key-0001',
      } as Record<string, string | string[]>),
    user: 'user' in options ? options.user : { sub: USER },
  };
  const handlerName = options.handler ?? 'bankTransfer';
  const context = {
    getHandler: () => FakeController.prototype[handlerName],
    getClass: () => FakeController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { guard, context, consume, decode, record };
}

function lastRecord(record: jest.Mock): PlayIntegrityVerdictEntry {
  return record.mock.calls[record.mock.calls.length - 1][0];
}

async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  try {
    await promise;
  } catch (error) {
    return error as HttpException;
  }
  throw new Error('expected the guard to refuse the request');
}

describe('PlayIntegrityGuard', () => {
  const saved: Record<string, string | undefined> = {};
  let logSpies: jest.SpyInstance[];

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.PLAY_INTEGRITY_CERT_SHA256 = CERT;
    logSpies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => {}),
    );
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    for (const spy of logSpies) spy.mockRestore();
  });

  function setMode(mode: string | undefined) {
    if (mode === undefined) delete process.env.PLAY_INTEGRITY_MODE;
    else process.env.PLAY_INTEGRITY_MODE = mode;
  }

  describe('off (the default)', () => {
    it.each([undefined, '', 'off', ' OFF '])(
      'given PLAY_INTEGRITY_MODE=%p > then allows without touching the store, Google or the recorder',
      async (mode) => {
        setMode(mode);
        const { guard, context, consume, decode, record } = setup();
        await expect(guard.canActivate(context)).resolves.toBe(true);
        expect(consume).not.toHaveBeenCalled();
        expect(decode).not.toHaveBeenCalled();
        expect(record).not.toHaveBeenCalled();
      },
    );

    it('given no signed-in user > then still allows (off never reads the request)', async () => {
      const { guard, context } = setup({ user: undefined });
      await expect(guard.canActivate(context)).resolves.toBe(true);
    });
  });

  it.each([undefined, 'shadow', 'enforce'])(
    'given a guarded route without @PlayIntegrityAction (mode %p) > then a 500 programming error',
    async (mode) => {
      setMode(mode);
      const { guard, context, consume } = setup({ handler: 'unannotated' });
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      expect(consume).not.toHaveBeenCalled();
    },
  );

  describe.each(['shadow', 'enforce', 'require'] as const)(
    'mode %s',
    (mode) => {
      const blocks = mode !== 'shadow';

      beforeEach(() => setMode(mode));

      it('given a passing verdict > then allows and records a pass', async () => {
        const { guard, context, record } = setup();
        await expect(guard.canActivate(context)).resolves.toBe(true);
        expect(lastRecord(record)).toEqual({
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: 'bank-key-0001',
          mode,
          outcome: 'pass',
          blocked: false,
          reasons: [],
          riskSignals: [],
          remediation: undefined,
          clientErrorCode: undefined,
          decodeMs: 321,
          signals: expect.objectContaining({
            app_recognition: 'PLAY_RECOGNIZED',
            cert_match: true,
          }),
        });
      });

      it(`given a hard failure > then ${blocks ? '403 PLAY_INTEGRITY_FAILED with its remediation' : 'allows and records the would-be block'}`, async () => {
        const { guard, context, record } = setup({
          decode: {
            ok: true,
            payload: verdict({
              deviceIntegrity: {
                deviceRecognitionVerdict: ['MEETS_BASIC_INTEGRITY'],
              },
            }),
            decodeMs: 10,
          },
        });
        if (blocks) {
          const error = await rejection(guard.canActivate(context));
          expect(error).toBeInstanceOf(ForbiddenException);
          expect(error.getResponse()).toEqual({
            statusCode: 403,
            code: 'PLAY_INTEGRITY_FAILED',
            message: PLAY_INTEGRITY_UNVERIFIED_MESSAGE,
            remediation: 'GET_INTEGRITY',
          });
        } else {
          await expect(guard.canActivate(context)).resolves.toBe(true);
        }
        expect(lastRecord(record)).toMatchObject({
          outcome: 'fail',
          blocked: blocks,
          reasons: ['DEVICE_INTEGRITY_MISSING'],
          remediation: 'GET_INTEGRITY',
        });
      });

      it('given a testing response > then it fails like any hard reason', async () => {
        const { guard, context, record } = setup({
          decode: {
            ok: true,
            payload: verdict({ testingDetails: { isTestingResponse: true } }),
            decodeMs: 10,
          },
        });
        const outcome = guard.canActivate(context);
        if (blocks) {
          const error = await rejection(outcome);
          expect(error.getResponse()).not.toHaveProperty('remediation');
        } else {
          await expect(outcome).resolves.toBe(true);
        }
        expect(lastRecord(record)).toMatchObject({
          outcome: 'fail',
          reasons: ['TESTING_RESPONSE'],
        });
      });

      it('given a risk signal NOT on the block list > then allows and records it', async () => {
        const { guard, context, record } = setup({
          decode: {
            ok: true,
            payload: verdict({
              environmentDetails: { playProtectVerdict: 'HIGH_RISK' },
            }),
            decodeMs: 10,
          },
        });
        await expect(guard.canActivate(context)).resolves.toBe(true);
        expect(lastRecord(record)).toMatchObject({
          outcome: 'pass',
          blocked: false,
          riskSignals: ['PLAY_PROTECT_HIGH_RISK'],
          remediation: undefined,
        });
      });

      it(`given a risk signal ON the block list > then ${blocks ? '403 with its remediation' : 'allows'}`, async () => {
        process.env.PLAY_INTEGRITY_BLOCK_SIGNALS = 'PLAY_PROTECT_HIGH_RISK';
        const { guard, context, record } = setup({
          decode: {
            ok: true,
            payload: verdict({
              environmentDetails: { playProtectVerdict: 'HIGH_RISK' },
            }),
            decodeMs: 10,
          },
        });
        if (blocks) {
          const error = await rejection(guard.canActivate(context));
          expect(error.getResponse()).toMatchObject({
            code: 'PLAY_INTEGRITY_FAILED',
            remediation: 'GET_STRONG_INTEGRITY',
          });
        } else {
          await expect(guard.canActivate(context)).resolves.toBe(true);
        }
        expect(lastRecord(record)).toMatchObject({
          outcome: 'fail',
          blocked: blocks,
          reasons: [],
          riskSignals: ['PLAY_PROTECT_HIGH_RISK'],
          remediation: 'GET_STRONG_INTEGRITY',
        });
      });

      it(`given no token on a required route > then ${mode === 'require' ? '403 PLAY_INTEGRITY_REQUIRED' : 'allows'} and records "missing" with the client code`, async () => {
        const { guard, context, consume, decode, record } = setup({
          headers: { 'x-play-integrity-error': '-12' },
        });
        if (mode === 'require') {
          const error = await rejection(guard.canActivate(context));
          expect(error).toBeInstanceOf(ForbiddenException);
          expect(error.getResponse()).toEqual({
            statusCode: 403,
            code: 'PLAY_INTEGRITY_REQUIRED',
            message: PLAY_INTEGRITY_UNVERIFIED_MESSAGE,
          });
        } else {
          await expect(guard.canActivate(context)).resolves.toBe(true);
        }
        expect(consume).not.toHaveBeenCalled();
        expect(decode).not.toHaveBeenCalled();
        expect(lastRecord(record)).toMatchObject({
          outcome: 'missing',
          blocked: mode === 'require',
          reasons: [],
          clientErrorCode: -12,
        });
      });

      it('given no token on a tokenOptional route > then always allows', async () => {
        const { guard, context, record } = setup({
          handler: 'manual',
          headers: {},
        });
        await expect(guard.canActivate(context)).resolves.toBe(true);
        expect(lastRecord(record)).toMatchObject({
          action: 'withdraw.manual',
          outcome: 'missing',
          blocked: false,
        });
      });

      it('given a presented token on a tokenOptional route > then it is still verified', async () => {
        const { guard, context, decode } = setup({
          handler: 'manual',
          decode: { ok: false, failure: 'token_invalid', decodeMs: 5 },
        });
        const outcome = guard.canActivate(context);
        if (blocks) await rejection(outcome);
        else await expect(outcome).resolves.toBe(true);
        expect(decode).toHaveBeenCalledTimes(1);
      });

      it.each([
        [
          'an oversized token',
          {
            'x-play-integrity-token': 'x'.repeat(16_385),
            'x-play-integrity-nonce': NONCE,
          },
          ['TOKEN_MALFORMED'],
        ],
        [
          'a nonce with the wrong shape',
          {
            'x-play-integrity-token': TOKEN,
            'x-play-integrity-nonce': 'short',
          },
          ['NONCE_MALFORMED'],
        ],
        [
          'a nonce with illegal characters',
          {
            'x-play-integrity-token': TOKEN,
            'x-play-integrity-nonce': `${'+'.repeat(43)}`,
          },
          ['NONCE_MALFORMED'],
        ],
        [
          'a token without a nonce',
          { 'x-play-integrity-token': TOKEN },
          ['NONCE_MALFORMED'],
        ],
        [
          'a nonce without a token',
          { 'x-play-integrity-nonce': NONCE },
          ['TOKEN_MALFORMED'],
        ],
      ])(
        'given %s > then fails without consuming the nonce or calling Google',
        async (_label, headers, reasons) => {
          const { guard, context, consume, decode, record } = setup({
            headers,
          });
          const outcome = guard.canActivate(context);
          if (blocks) {
            const error = await rejection(outcome);
            expect(error.getResponse()).toMatchObject({
              code: 'PLAY_INTEGRITY_FAILED',
            });
            expect(error.getResponse()).not.toHaveProperty('remediation');
          } else {
            await expect(outcome).resolves.toBe(true);
          }
          expect(consume).not.toHaveBeenCalled();
          expect(decode).not.toHaveBeenCalled();
          expect(lastRecord(record)).toMatchObject({
            outcome: 'fail',
            blocked: blocks,
            reasons,
          });
        },
      );

      it.each(['NONCE_INVALID', 'NONCE_BINDING_MISMATCH'] as const)(
        'given the store refuses the nonce as %s > then fails and Google is never called',
        async (reason) => {
          const { guard, context, decode, record } = setup({
            consume: { ok: false, reason },
          });
          const outcome = guard.canActivate(context);
          if (blocks) await rejection(outcome);
          else await expect(outcome).resolves.toBe(true);
          expect(decode).not.toHaveBeenCalled();
          expect(lastRecord(record)).toMatchObject({
            outcome: 'fail',
            blocked: blocks,
            reasons: [reason],
          });
        },
      );

      it('given Google refuses the token (400) > then TOKEN_INVALID fails', async () => {
        const { guard, context, record } = setup({
          decode: { ok: false, failure: 'token_invalid', decodeMs: 40 },
        });
        const outcome = guard.canActivate(context);
        if (blocks) {
          const error = await rejection(outcome);
          expect(error).toBeInstanceOf(ForbiddenException);
        } else {
          await expect(outcome).resolves.toBe(true);
        }
        expect(lastRecord(record)).toMatchObject({
          outcome: 'fail',
          reasons: ['TOKEN_INVALID'],
          decodeMs: 40,
        });
      });

      it.each([
        ['unavailable', 'DECODER_UNAVAILABLE'],
        ['unconfigured', 'DECODER_UNCONFIGURED'],
      ] as const)(
        `given the decoder is %s > then an outage: ${mode === 'require' ? '503 PLAY_INTEGRITY_UNAVAILABLE' : 'allowed'}`,
        async (failure, reason) => {
          const { guard, context, record } = setup({
            decode: { ok: false, failure },
          });
          if (mode === 'require') {
            const error = await rejection(guard.canActivate(context));
            expect(error).toBeInstanceOf(ServiceUnavailableException);
            expect(error.getResponse()).toEqual({
              statusCode: 503,
              code: 'PLAY_INTEGRITY_UNAVAILABLE',
              message: PLAY_INTEGRITY_UNAVAILABLE_MESSAGE,
            });
          } else {
            await expect(guard.canActivate(context)).resolves.toBe(true);
          }
          expect(lastRecord(record)).toMatchObject({
            outcome: 'outage',
            blocked: mode === 'require',
            reasons: [reason],
          });
        },
      );

      it('given the nonce store is down > then an outage, and Google is never called', async () => {
        const { guard, context, decode, record } = setup({
          consume: new Error('mongo down'),
        });
        const outcome = guard.canActivate(context);
        if (mode === 'require') {
          expect(await rejection(outcome)).toBeInstanceOf(
            ServiceUnavailableException,
          );
        } else {
          await expect(outcome).resolves.toBe(true);
        }
        expect(decode).not.toHaveBeenCalled();
        expect(lastRecord(record)).toMatchObject({
          outcome: 'outage',
          reasons: ['NONCE_STORE_UNAVAILABLE'],
        });
      });

      it('consumes the nonce BEFORE asking Google, bound to member, action and key', async () => {
        const { guard, context, consume, decode } = setup();
        await guard.canActivate(context);
        expect(consume).toHaveBeenCalledWith({
          nonce: NONCE,
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: 'bank-key-0001',
        });
        expect(decode).toHaveBeenCalledWith(TOKEN);
        expect(consume.mock.invocationCallOrder[0]).toBeLessThan(
          decode.mock.invocationCallOrder[0],
        );
      });

      it('given the recorder rejects or throws > then the decision is unchanged', async () => {
        for (const record of [
          jest.fn().mockRejectedValue(new Error('write failed')),
          jest.fn(() => {
            throw new Error('sync failure');
          }),
        ]) {
          const passing = setup({ record });
          await expect(
            passing.guard.canActivate(passing.context),
          ).resolves.toBe(true);
          const failing = setup({
            record,
            decode: { ok: false, failure: 'token_invalid' },
          });
          const outcome = failing.guard.canActivate(failing.context);
          if (blocks) {
            expect(await rejection(outcome)).toBeInstanceOf(ForbiddenException);
          } else {
            await expect(outcome).resolves.toBe(true);
          }
        }
      });

      it('never puts the token or nonce into a record or a log line', async () => {
        const { guard, context, record } = setup({
          decode: { ok: false, failure: 'token_invalid' },
        });
        await guard.canActivate(context).catch(() => undefined);
        const written = JSON.stringify([
          record.mock.calls,
          ...logSpies.map((spy) => spy.mock.calls),
        ]);
        expect(written).not.toContain(TOKEN);
        expect(written).not.toContain(NONCE);
      });
    },
  );

  describe('request parsing', () => {
    beforeEach(() => setMode('enforce'));

    it('reads the first value of array headers, trimmed', async () => {
      const { guard, context, consume, decode } = setup({
        headers: {
          'x-play-integrity-token': [` ${TOKEN} `, 'second'],
          'x-play-integrity-nonce': [`${NONCE}=`],
          'idempotency-key': [' bank-key-0001 '],
        },
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(decode).toHaveBeenCalledWith(TOKEN);
      expect(consume).toHaveBeenCalledWith(
        expect.objectContaining({
          nonce: `${NONCE}=`,
          idempotencyKey: 'bank-key-0001',
        }),
      );
    });

    it.each([
      ['-100', -100],
      ['0', 0],
      ['-1000', -1000],
      [' -3 ', -3],
      ['-1001', undefined],
      ['5', undefined],
      ['abc', undefined],
      ['-3.5', undefined],
    ])('records the client error header %p as %p', async (header, expected) => {
      const { guard, context, record } = setup({
        headers: { 'x-play-integrity-error': header },
      });
      await guard.canActivate(context);
      expect(lastRecord(record).clientErrorCode).toBe(expected);
    });

    it('given an unrecognized mode > then it verifies as shadow and never blocks', async () => {
      setMode('enfroce');
      const { guard, context, record } = setup({
        decode: { ok: false, failure: 'token_invalid' },
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(lastRecord(record)).toMatchObject({
        mode: 'shadow',
        outcome: 'fail',
        blocked: false,
      });
    });

    it('given no signed-in member in enforce > then 401 without consuming anything', async () => {
      const { guard, context, consume } = setup({ user: undefined });
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(consume).not.toHaveBeenCalled();
    });

    it('given no signed-in member in shadow > then allows (shadow never blocks)', async () => {
      setMode('shadow');
      const { guard, context, consume } = setup({ user: {} });
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(consume).not.toHaveBeenCalled();
    });
  });

  describe('given Google refuses our service-account credential (real decoder)', () => {
    beforeEach(() => {
      googleMocks.decodeIntegrityToken.mockReset();
      process.env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON = JSON.stringify({
        type: 'service_account',
        client_email: 'fake-sa@fake-project.iam.gserviceaccount.com',
        private_key: 'fake-private-key-material-not-real',
      });
      // The OAuth token exchange before the decode call answers HTTP 400:
      // that is a problem with our credential, not with the member's device.
      const tokenEndpointUrl = new URL('https://oauth2.googleapis.com/token');
      googleMocks.decodeIntegrityToken.mockRejectedValue(
        Object.assign(new Error('invalid_grant'), {
          status: 400,
          code: 400,
          config: { url: tokenEndpointUrl },
          response: {
            status: 400,
            data: { error: 'invalid_grant' },
            config: { url: tokenEndpointUrl },
          },
        }),
      );
    });

    it('in enforce > then allowed and recorded as an outage, not a device failure', async () => {
      setMode('enforce');
      const { guard, context, record } = setup({
        decoder: new PlayIntegrityDecoder(),
      });
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(googleMocks.decodeIntegrityToken).toHaveBeenCalledTimes(1);
      expect(lastRecord(record)).toMatchObject({
        outcome: 'outage',
        blocked: false,
        reasons: ['DECODER_UNAVAILABLE'],
      });
    });

    it('in require > then 503 PLAY_INTEGRITY_UNAVAILABLE', async () => {
      setMode('require');
      const { guard, context, record } = setup({
        decoder: new PlayIntegrityDecoder(),
      });
      const error = await rejection(guard.canActivate(context));
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(error.getResponse()).toMatchObject({
        code: 'PLAY_INTEGRITY_UNAVAILABLE',
      });
      expect(lastRecord(record)).toMatchObject({
        outcome: 'outage',
        blocked: true,
        reasons: ['DECODER_UNAVAILABLE'],
      });
    });
  });
});
