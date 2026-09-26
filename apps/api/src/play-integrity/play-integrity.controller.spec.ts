import 'reflect-metadata';

import { UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from 'src/legal-documents/terms-access.decorator';

import { PlayIntegrityChallengeDto } from './dto/play-integrity-challenge.dto';
import { PLAY_INTEGRITY_ACTIONS } from './play-integrity-actions';
import { PlayIntegrityController } from './play-integrity.controller';

const USER = '64b000000000000000000001';
const EXPIRES = new Date('2026-09-26T10:05:00.000Z');
// Obviously fake 43-char nonce.
const NONCE = 'C'.repeat(43);

describe('PlayIntegrityController', () => {
  const ENV_KEYS = [
    'PLAY_INTEGRITY_MODE',
    'PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  let issue: jest.Mock;
  let controller: PlayIntegrityController;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    issue = jest.fn().mockResolvedValue({ nonce: NONCE, expiresAt: EXPIRES });
    controller = new PlayIntegrityController({ issue } as never);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  const req = (sub: string | undefined = USER) => ({ user: { sub } });

  it.each([undefined, '', 'off'])(
    'given PLAY_INTEGRITY_MODE=%p > then answers { enabled: false } and mints nothing',
    async (mode) => {
      if (mode !== undefined) process.env.PLAY_INTEGRITY_MODE = mode;
      await expect(
        controller.challenge(req(), { action: 'withdraw.bank_transfer' }),
      ).resolves.toEqual({ enabled: false });
      expect(issue).not.toHaveBeenCalled();
    },
  );

  it.each(['shadow', 'enforce', 'require', 'unrecognized-value'])(
    'given mode %p > then mints a nonce for the caller and action',
    async (mode) => {
      process.env.PLAY_INTEGRITY_MODE = mode;
      await expect(
        controller.challenge(req(), {
          action: 'withdraw.bank_transfer',
          idempotency_key: 'bank-key-0001',
        }),
      ).resolves.toEqual({
        enabled: true,
        nonce: NONCE,
        expires_at: EXPIRES.toISOString(),
      });
      expect(issue).toHaveBeenCalledWith({
        userId: USER,
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-0001',
      });
    },
  );

  it('given no idempotency key > then binds to member and action only', async () => {
    process.env.PLAY_INTEGRITY_MODE = 'shadow';
    await controller.challenge(req(), { action: 'withdraw.method_create' });
    expect(issue).toHaveBeenCalledWith({
      userId: USER,
      action: 'withdraw.method_create',
      idempotencyKey: undefined,
    });
  });

  it('given a digits-only cloud project number > then returns it for the classic request', async () => {
    process.env.PLAY_INTEGRITY_MODE = 'shadow';
    process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER = '123456789012';
    await expect(
      controller.challenge(req(), { action: 'withdraw.create' }),
    ).resolves.toMatchObject({ cloud_project_number: '123456789012' });
  });

  it('given a malformed cloud project number > then omits it', async () => {
    process.env.PLAY_INTEGRITY_MODE = 'shadow';
    process.env.PLAY_INTEGRITY_CLOUD_PROJECT_NUMBER = 'gogocash-7518f';
    const result = await controller.challenge(req(), {
      action: 'withdraw.create',
    });
    expect(result).not.toHaveProperty('cloud_project_number');
  });

  it.each([undefined, '', '   ', 'not-an-object-id'])(
    'given the member id %p > then 401 without minting',
    async (sub) => {
      process.env.PLAY_INTEGRITY_MODE = 'shadow';
      // Built inline: `req(undefined)` would fall back to the default member.
      await expect(
        controller.challenge({ user: { sub } }, { action: 'withdraw.create' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(issue).not.toHaveBeenCalled();
    },
  );

  describe('route contract', () => {
    const handler = PlayIntegrityController.prototype.challenge;

    it('authenticates, then Terms, then rate limits — in that order', () => {
      expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([
        FirebaseAuthGuard,
        TermsAcceptanceGuard,
        RateLimitGuard,
      ]);
      expect(
        Reflect.getMetadata(TERMS_ACCESS_KEY, PlayIntegrityController),
      ).toBe('essential');
    });

    it('caps nonces at 10 a minute per member, with a higher per-client ceiling', () => {
      const limit = Reflect.getMetadata(RATE_LIMIT_KEY, handler);
      expect(limit).toEqual({
        windowMs: 60_000,
        max: 10,
        authenticatedPrincipal: { maxPerClient: 60 },
      });
      // Members behind one carrier NAT address share the client bucket, so it
      // must stay well above the per-member budget.
      expect(limit.authenticatedPrincipal.maxPerClient).toBeGreaterThan(
        limit.max,
      );
    });

    it('answers 200, not 201', () => {
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, handler)).toBe(200);
    });
  });
});

describe('PlayIntegrityChallengeDto', () => {
  async function errorsFor(body: Record<string, unknown>) {
    const errors = await validate(
      plainToInstance(PlayIntegrityChallengeDto, body),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    return errors.map((error) => error.property);
  }

  it.each(PLAY_INTEGRITY_ACTIONS)('accepts the action %s', async (action) => {
    expect(await errorsFor({ action })).toEqual([]);
  });

  it.each([undefined, '', 'withdraw.everything', 42])(
    'refuses the action %p',
    async (action) => {
      expect(await errorsFor({ action })).toContain('action');
    },
  );

  it.each(['bank-key-0001', 'a'.repeat(128), 'ab:cd.ef_gh-12'])(
    'accepts the idempotency key %p',
    async (key) => {
      expect(
        await errorsFor({ action: 'withdraw.create', idempotency_key: key }),
      ).toEqual([]);
    },
  );

  it.each(['short', 'a'.repeat(129), 'has space here', 'semi;colon!', 42])(
    'refuses the idempotency key %p',
    async (key) => {
      expect(
        await errorsFor({ action: 'withdraw.create', idempotency_key: key }),
      ).toContain('idempotency_key');
    },
  );

  it('refuses unknown fields, such as a token in the body', async () => {
    expect(
      await errorsFor({ action: 'withdraw.create', integrity_token: 'x' }),
    ).toContain('integrity_token');
  });
});
