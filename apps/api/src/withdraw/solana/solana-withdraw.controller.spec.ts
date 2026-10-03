import 'reflect-metadata';

import { ValidationPipe } from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from 'src/legal-documents/terms-access.decorator';
import { PLAY_INTEGRITY_ACTION_KEY } from 'src/play-integrity/play-integrity-action.decorator';
import { PLAY_INTEGRITY_ACTIONS } from 'src/play-integrity/play-integrity-actions';
import { PlayIntegrityGuard } from 'src/play-integrity/play-integrity.guard';

import { SolanaChallengeDto, SolanaSubmitDto } from './dto/solana-withdraw.dto';
import { SolanaWithdrawController } from './solana-withdraw.controller';
import type { SolanaWithdrawService } from './solana-withdraw.service';

/**
 * #2988 — the member routes' guards, rate limits, Play Integrity action and
 * body allowlist (contract v0 §7.1). RBAC: these are member routes only, so
 * no admin guard or role may sit on them.
 */
const proto = SolanaWithdrawController.prototype;
type Handler = 'getConfig' | 'createChallenge' | 'submit' | 'getWithdrawal';

const ROUTES: Array<
  [
    Handler,
    number,
    string,
    unknown[],
    { max: number; maxPerClient: number; key: string },
  ]
> = [
  [
    'getConfig',
    0,
    'config',
    [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    { max: 30, maxPerClient: 120, key: 'withdraw:solana:config' },
  ],
  [
    'createChallenge',
    1,
    'challenge',
    [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    { max: 10, maxPerClient: 40, key: 'withdraw:solana:challenge' },
  ],
  [
    'submit',
    1,
    'withdrawals',
    [
      FirebaseAuthGuard,
      TermsAcceptanceGuard,
      RateLimitGuard,
      PlayIntegrityGuard,
    ],
    { max: 5, maxPerClient: 20, key: 'withdraw:solana:withdrawals' },
  ],
  [
    'getWithdrawal',
    0,
    'withdrawals/:id',
    [FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard],
    { max: 60, maxPerClient: 240, key: 'withdraw:solana:withdrawal' },
  ],
];

describe('SolanaWithdrawController (contract v0 §7.1)', () => {
  it('mounts at withdraw/solana with the essential terms classification', () => {
    expect(Reflect.getMetadata(PATH_METADATA, SolanaWithdrawController)).toBe(
      'withdraw/solana',
    );
    expect(
      Reflect.getMetadata(TERMS_ACCESS_KEY, SolanaWithdrawController),
    ).toBe('essential');
  });

  it.each(ROUTES)(
    '%s > method, path and guards in the contract order',
    (handler, method, path, guards) => {
      expect(Reflect.getMetadata(METHOD_METADATA, proto[handler])).toBe(method);
      expect(Reflect.getMetadata(PATH_METADATA, proto[handler])).toBe(path);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto[handler])).toEqual(
        guards,
      );
    },
  );

  it.each(ROUTES)(
    '%s > rate limit per member with a per-client ceiling',
    (handler, _method, _path, _guards, limit) => {
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, proto[handler])).toEqual({
        windowMs: 60_000,
        max: limit.max,
        key: limit.key,
        authenticatedPrincipal: { maxPerClient: limit.maxPerClient },
      });
    },
  );

  it('submit > PlayIntegrityGuard last, action withdraw.solana_submit, tokenOptional', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      proto.submit,
    ) as unknown[];
    expect(guards[guards.length - 1]).toBe(PlayIntegrityGuard);
    expect(
      Reflect.getMetadata(PLAY_INTEGRITY_ACTION_KEY, proto.submit),
    ).toEqual({ action: 'withdraw.solana_submit', tokenOptional: true });
    expect(PLAY_INTEGRITY_ACTIONS).toContain('withdraw.solana_submit');
  });

  it('only the submit carries PlayIntegrityGuard or an action', () => {
    for (const handler of [
      'getConfig',
      'createChallenge',
      'getWithdrawal',
    ] as const) {
      const guards = (Reflect.getMetadata(GUARDS_METADATA, proto[handler]) ??
        []) as unknown[];
      expect(guards).not.toContain(PlayIntegrityGuard);
      expect(
        Reflect.getMetadata(PLAY_INTEGRITY_ACTION_KEY, proto[handler]),
      ).toBeUndefined();
    }
  });

  it('RBAC: member routes carry no admin guard and no admin role', () => {
    for (const [handler] of ROUTES) {
      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        proto[handler],
      ) as unknown[];
      expect(guards).not.toContain(AuthAdminGuard);
      expect(guards).not.toContain(RolesGuard);
      expect(Reflect.getMetadata(ROLES_KEY, proto[handler])).toBeUndefined();
    }
  });

  it('challenge and submit answer 201 by default', () => {
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.createChallenge)).toBe(
      201,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.submit)).toBe(201);
  });

  describe('handlers delegate with the authenticated subject only', () => {
    const USER = '64f0000000000000004a9011';
    function controller() {
      const service = {
        getConfig: jest.fn().mockResolvedValue({ enabled: false }),
        createChallenge: jest.fn().mockResolvedValue({ challenge_id: 'c' }),
        submit: jest.fn(),
        getWithdrawal: jest.fn().mockResolvedValue({ withdrawal_id: 'w' }),
      };
      return {
        service,
        subject: new SolanaWithdrawController(
          service as unknown as SolanaWithdrawService,
        ),
      };
    }
    const req = { user: { sub: USER } } as never;

    it('submit > 201 for a new row and 200 for a replay, body unchanged', async () => {
      const { service, subject } = controller();
      const res = { status: jest.fn() };
      service.submit.mockResolvedValueOnce({
        httpStatus: 201,
        body: { withdrawal_id: 'w', reused: false },
      });
      await expect(
        subject.submit(req, {} as never, 'solana-x', res as never),
      ).resolves.toEqual({ withdrawal_id: 'w', reused: false });
      expect(res.status).toHaveBeenLastCalledWith(201);

      service.submit.mockResolvedValueOnce({
        httpStatus: 200,
        body: { withdrawal_id: 'w', reused: true },
      });
      await subject.submit(req, {} as never, 'solana-x', res as never);
      expect(res.status).toHaveBeenLastCalledWith(200);
      expect(service.submit).toHaveBeenCalledWith(USER, 'solana-x', {});
    });

    it('config, challenge and status pass the token subject', async () => {
      const { service, subject } = controller();
      await subject.getConfig(req);
      await subject.createChallenge(req, { amount: '1' } as never);
      await subject.getWithdrawal(req, 'abc');
      expect(service.getConfig).toHaveBeenCalledWith(USER);
      expect(service.createChallenge).toHaveBeenCalledWith(USER, {
        amount: '1',
      });
      expect(service.getWithdrawal).toHaveBeenCalledWith(USER, 'abc');
    });
  });

  // §7: whitelist + forbidNonWhitelisted. An unknown, missing or mistyped
  // field is the code-less ValidationPipe 400, through the exact global pipe.
  describe('body DTO allowlist', () => {
    const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
    const asBody = (metatype: unknown) =>
      ({ type: 'body', metatype }) as Parameters<
        ValidationPipe['transform']
      >[1];

    const CHALLENGE = {
      amount: '100.00',
      currency: 'THB',
      recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
    };
    const SUBMIT = {
      challenge_id: 'bc01b9050c0f77c14430cea2',
      address: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
      signed_message: '',
      signature:
        '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru',
    };

    it('accepts the exact challenge and submit bodies, values untouched', async () => {
      await expect(
        pipe.transform({ ...CHALLENGE }, asBody(SolanaChallengeDto)),
      ).resolves.toEqual(CHALLENGE);
      await expect(
        pipe.transform({ ...SUBMIT }, asBody(SolanaSubmitDto)),
      ).resolves.toEqual(SUBMIT);
    });

    it.each([
      ['an unknown field', { ...CHALLENGE, payout_id: 'x' }],
      ['a client-chosen amount_atomic', { ...CHALLENGE, amount_atomic: '1' }],
      ['a missing recipient', { amount: '1', currency: 'THB' }],
      ['a numeric amount', { ...CHALLENGE, amount: 100 }],
    ])('challenge > %s > 400', async (_label, body) => {
      await expect(
        pipe.transform(body, asBody(SolanaChallengeDto)),
      ).rejects.toMatchObject({ status: 400 });
    });

    it.each([
      ['an unknown field', { ...SUBMIT, amount: '100' }],
      ['a recipient override', { ...SUBMIT, recipient: SUBMIT.address }],
      ['a missing signed_message', { ...SUBMIT, signed_message: undefined }],
      ['a numeric signature', { ...SUBMIT, signature: 1 }],
    ])('submit > %s > 400', async (_label, body) => {
      await expect(
        pipe.transform(body, asBody(SolanaSubmitDto)),
      ).rejects.toMatchObject({ status: 400 });
    });

    it('never rewrites a value: a lower-cased or padded address passes through as sent', async () => {
      const body = { ...SUBMIT, address: ` ${SUBMIT.address.toLowerCase()} ` };
      await expect(
        pipe.transform({ ...body }, asBody(SolanaSubmitDto)),
      ).resolves.toEqual(body);
    });
  });
});
