import { DAILY_CHECKIN_ERROR_CODES } from '@gogocash/contracts';
import {
  ArgumentsHost,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  SUPPORT_CHAT_ERROR_CODES,
} from '@gogocash/contracts';

import { SanitisedExceptionFilter } from './sanitised-exception.filter';

function invoke(exception: unknown, url = '/policy/category/abc/retire') {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const host = {
    switchToHttp: () => ({
      getResponse: () => ({ status }),
      getRequest: () => ({
        method: 'POST',
        url,
      }),
    }),
  } as unknown as ArgumentsHost;

  new SanitisedExceptionFilter().catch(exception, host);
  return { status: status.mock.calls[0][0], body: json.mock.calls[0][0] };
}

describe('SanitisedExceptionFilter', () => {
  it('given a plain HttpException > then returns the sanitised envelope only', () => {
    const { status, body } = invoke(
      new UnauthorizedException('token not found'),
    );
    expect(status).toBe(401);
    expect(body).toEqual({
      statusCode: 401,
      message: 'token not found',
      timestamp: expect.any(String),
      path: '/policy/category/abc/retire',
    });
  });

  it('given a generic Error > then never leaks its message', () => {
    const { status, body } = invoke(
      new Error('mongodb: connection string @host leaked'),
    );
    expect(status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(body.code).toBeUndefined();
  });

  it('given an unlisted structured error code > then drops code and extra fields', () => {
    const { body } = invoke(
      new InternalServerErrorException({
        code: 'STRIPE_RAW_ERROR',
        message: 'boom',
        secret_field: 'do-not-leak',
      }),
    );
    expect(body.code).toBeUndefined();
    expect((body as Record<string, unknown>).secret_field).toBeUndefined();
    expect(body.message).toBe('boom');
  });

  it('given the POLICY_CATEGORY_REFERENCED conflict > then surfaces code + numeric reference_counts', () => {
    const { status, body } = invoke(
      new ConflictException({
        statusCode: 409,
        code: 'POLICY_CATEGORY_REFERENCED',
        message: 'Category is referenced by offers and cannot be retired.',
        reference_counts: {
          offer_policy_category_id: 2,
          offer_categories_normalized: 5,
          unique_offers: 6,
        },
      }),
    );
    expect(status).toBe(409);
    expect(body.code).toBe('POLICY_CATEGORY_REFERENCED');
    expect(body.message).toBe(
      'Category is referenced by offers and cannot be retired.',
    );
    expect(body.reference_counts).toEqual({
      offer_policy_category_id: 2,
      offer_categories_normalized: 5,
      unique_offers: 6,
    });
  });

  it.each([
    'SLIP_NO_QR',
    'SLIP_OCR_EMPTY',
    'NOT_A_SLIP',
    'TOO_LARGE',
    'BAD_AMOUNT',
  ])('given the slip-read code %s > then it reaches the client', (code) => {
    // The add panel picks its own copy per code. Without the passthrough every
    // failure collapses into one generic "import failed" line.
    const { body } = invoke(
      new UnprocessableEntityException({ statusCode: 422, code }),
    );
    expect(body.code).toBe(code);
  });

  it('given an allowlisted code with a non-numeric reference_counts > then omits the tampered details but keeps code', () => {
    const { body } = invoke(
      new ConflictException({
        code: 'POLICY_CATEGORY_REFERENCED',
        message: 'blocked',
        reference_counts: {
          unique_offers: 'DROP TABLE',
          leaked: { nested: 'x' },
        },
      }),
    );
    expect(body.code).toBe('POLICY_CATEGORY_REFERENCED');
    expect(body.reference_counts).toBeUndefined();
  });

  it('given a duplicate withdrawal method conflict > then surfaces only its stable allowlisted code', () => {
    const { status, body } = invoke(
      new ConflictException({
        code: 'WITHDRAW_METHOD_DUPLICATE',
        message: 'This payout method is already saved.',
        account_no: '00123999',
        reference_counts: { leaked: 1 },
        retry_after_seconds: 99,
      }),
    );

    expect(status).toBe(409);
    expect(body.code).toBe('WITHDRAW_METHOD_DUPLICATE');
    expect(body.message).toBe('This payout method is already saved.');
    expect((body as Record<string, unknown>).account_no).toBeUndefined();
    expect(body.reference_counts).toBeUndefined();
    expect(body.retry_after_seconds).toBeUndefined();
  });

  it('given a rewarded-ad daily cap > then preserves the stable client code', () => {
    const { status, body } = invoke(
      new ForbiddenException({
        code: 'REWARDED_ADS_DAILY_CAP',
        message: 'Daily rewarded-ad cap reached.',
        remainingToday: 0,
      }),
    );
    expect(status).toBe(403);
    expect(body.code).toBe('REWARDED_ADS_DAILY_CAP');
    expect((body as Record<string, unknown>).remainingToday).toBeUndefined();
  });

  // v2 Home engagement: the app branches on each of these codes (unmount the
  // Daily Rewards card, hide the boost, retry a busy permit, reset the feed
  // cursor), so each must survive the filter with nothing beside it.
  it.each([
    ['DAILY_CHECKIN_DISABLED', new NotFoundException({})],
    ['DAILY_CHECKIN_MISCONFIGURED', new ServiceUnavailableException({})],
    ['DAILY_CHECKIN_BOOST_UNAVAILABLE', new ForbiddenException({})],
    ['REWARDED_ADS_PERMIT_BUSY', new ConflictException({})],
    ['HOME_FEED_CURSOR_INVALID', new BadRequestException({})],
  ] as const)(
    'given the engagement code %s > then surfaces only the code and message',
    (code, template) => {
      const exception = new HttpException(
        {
          code,
          message: 'Refused.',
          schedule: 'must-not-leak',
          reference_counts: { claims: 1 },
          retry_after_seconds: 30,
        },
        template.getStatus(),
      );
      const { status, body } = invoke(exception);
      expect(status).toBe(template.getStatus());
      expect(body.code).toBe(code);
      expect(Object.keys(body).sort()).toEqual(
        ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
      );
    },
  );

  it('given the daily check-in contract error codes > then every one is allowlisted', () => {
    for (const code of DAILY_CHECKIN_ERROR_CODES) {
      const { body } = invoke(
        new ForbiddenException({ code, message: 'Refused.' }),
      );
      expect(body.code).toBe(code);
    }
  });

  it.each(['GOGOPASS_PERMIT_CONFLICT', 'GOGOPASS_PILOT_FULL'])(
    'given the %s billing conflict > then preserves the stable client code',
    (code) => {
      const { status, body } = invoke(
        new ConflictException({
          code,
          message: 'GoGoPass purchase cannot continue.',
          provider_payload: 'must-not-leak',
        }),
      );

      expect(status).toBe(409);
      expect(body.code).toBe(code);
      expect(
        (body as Record<string, unknown>).provider_payload,
      ).toBeUndefined();
    },
  );

  // #1284: the limiter dimension must SURVIVE this filter. RateLimitGuard emits
  // `bucket` and the customer app already parses it into ApiError, but this
  // filter rebuilds the envelope from an allowlist — so while `bucket` was
  // dropped here the whole chain was dead in production and
  // `affiliate_mint_fallback:rate_limited:self` stayed undecidable (a per-member
  // cap and a shared-budget defect have opposite remedies).
  // #3040/#3041: a maintenance refusal must reach installed apps as
  // MAINTENANCE plus its retry hint, on both the 503 write refusal and the
  // 504 the mint and click-out answer, or the app reads it as a broken shop.
  it.each([503, 504])(
    'given a %s maintenance refusal > then surfaces MAINTENANCE and its integer retry hint',
    (statusCode) => {
      const { status, body } = invoke(
        new HttpException(
          {
            code: 'MAINTENANCE',
            message: 'Service is under maintenance.',
            retry_after_seconds: 120,
            detail: 'must not leak',
          },
          statusCode,
        ),
      );
      expect(status).toBe(statusCode);
      expect(body.code).toBe('MAINTENANCE');
      expect(body.retry_after_seconds).toBe(120);
      expect(JSON.stringify(body)).not.toContain('must not leak');
    },
  );

  it('given a maintenance retry hint past the hour cap > then clamps it to 3600', () => {
    const { body } = invoke(
      new HttpException(
        { code: 'MAINTENANCE', message: 'x', retry_after_seconds: 99999 },
        503,
      ),
    );
    expect(body.retry_after_seconds).toBe(3600);
  });

  it('given a rate-limit response > then surfaces the code, integer retry metadata, and the limiter bucket', () => {
    const { status, body } = invoke(
      new HttpException(
        {
          code: 'RATE_LIMITED',
          message: 'Too many requests.',
          retry_after_seconds: 12.4,
          bucket: 'client-fallback:edge-unverified',
        },
        429,
      ),
    );

    expect(status).toBe(429);
    expect(body.code).toBe('RATE_LIMITED');
    expect(body.retry_after_seconds).toBe(13);
    expect((body as Record<string, unknown>).bucket).toBe(
      'client-fallback:edge-unverified',
    );
  });

  // The passthrough is a shape gate, not a hole: anything that could carry a
  // key, hash, IP, or unbounded text behind the same field name is dropped.
  it.each([
    [
      'a bucket key with an identifying suffix',
      '/involve/create-affiliate::client:10.0.0.1',
    ],
    ['a principal hash', 'principal:9f2c1ab34de5f6a7b8c9d0e1'],
    ['an unbounded label', 'a'.repeat(200)],
    ['a non-string', 42],
  ])('given %s in the bucket field > then drops it', (_label, bucket) => {
    const { body } = invoke(
      new HttpException(
        { code: 'RATE_LIMITED', message: 'Too many requests.', bucket },
        429,
      ),
    );

    expect(body.code).toBe('RATE_LIMITED');
    expect((body as Record<string, unknown>).bucket).toBeUndefined();
  });

  // Scoped to rate-limit codes, exactly like retry_after_seconds — an unrelated
  // allowlisted error must not gain a new passthrough field.
  it('given a non-rate-limit code carrying a bucket > then drops it', () => {
    const { body } = invoke(
      new ConflictException({
        code: 'WITHDRAW_METHOD_DUPLICATE',
        message: 'This payout method is already saved.',
        bucket: 'principal',
      }),
    );

    expect(body.code).toBe('WITHDRAW_METHOD_DUPLICATE');
    expect((body as Record<string, unknown>).bucket).toBeUndefined();
  });

  // #1243: a 429 is the one status the bare number cannot triage — our own
  // RateLimitGuard (RATE_LIMITED) and Involve's provider cap
  // (PROVIDER_RATE_LIMITED) both return 429 and their fixes are opposite
  // (widen our own budget vs page about the provider). The app splits the
  // error-tracking fingerprint on this code, so dropping it here collapsed
  // both causes into one untriageable issue and made the `:provider` bucket
  // unreachable in production.
  it('given an Involve provider rate-limit > then surfaces the provider code so the app can split it from our own throttle', () => {
    const { status, body } = invoke(
      new HttpException(
        {
          code: 'PROVIDER_RATE_LIMITED',
          message:
            'Cashback tracking is busy right now. Please try again in a moment.',
          retry_after_seconds: 30,
          upstream_body: 'do-not-leak',
        },
        429,
      ),
    );

    expect(status).toBe(429);
    expect(body.code).toBe('PROVIDER_RATE_LIMITED');
    expect(body.retry_after_seconds).toBe(30);
    expect((body as Record<string, unknown>).upstream_body).toBeUndefined();
  });

  // Play Integrity v1: the app picks its copy and its remediation dialog from
  // these codes. Without the passthrough every refusal collapses into a bare
  // 403/503 and the Play dialog that could fix the device is never offered.
  it.each([
    ['PLAY_INTEGRITY_REQUIRED', 403],
    ['PLAY_INTEGRITY_FAILED', 403],
    ['PLAY_INTEGRITY_UNAVAILABLE', 503],
  ])('given %s > then the code reaches the client', (code, status) => {
    const { status: sent, body } = invoke(
      new HttpException(
        { statusCode: status, code, message: 'Device check.' },
        status,
      ),
      '/withdraw/bank-transfer',
    );
    expect(sent).toBe(status);
    expect(body.code).toBe(code);
    expect(body.message).toBe('Device check.');
  });

  it.each([
    'GET_LICENSED',
    'CLOSE_UNKNOWN_ACCESS_RISK',
    'CLOSE_ALL_ACCESS_RISK',
    'GET_INTEGRITY',
    'GET_STRONG_INTEGRITY',
  ])(
    'given PLAY_INTEGRITY_FAILED naming the %s dialog > then the remediation survives',
    (remediation) => {
      const { body } = invoke(
        new ForbiddenException({
          statusCode: 403,
          code: 'PLAY_INTEGRITY_FAILED',
          message: 'Device check.',
          remediation,
        }),
      );
      expect((body as Record<string, unknown>).remediation).toBe(remediation);
    },
  );

  it.each([
    ['an unknown dialog name', 'OPEN_SETTINGS'],
    ['free text', 'please reinstall from https://example.test'],
    ['a non-string', 4],
  ])(
    'given PLAY_INTEGRITY_FAILED with %s as remediation > then drops it but keeps the code',
    (_label, remediation) => {
      const { body } = invoke(
        new ForbiddenException({
          code: 'PLAY_INTEGRITY_FAILED',
          message: 'Device check.',
          remediation,
        }),
      );
      expect(body.code).toBe('PLAY_INTEGRITY_FAILED');
      expect((body as Record<string, unknown>).remediation).toBeUndefined();
    },
  );

  it.each(['PLAY_INTEGRITY_REQUIRED', 'WITHDRAW_METHOD_DUPLICATE'])(
    'given %s carrying a remediation > then drops it (scoped to PLAY_INTEGRITY_FAILED)',
    (code) => {
      const { body } = invoke(
        new ForbiddenException({
          code,
          message: 'Refused.',
          remediation: 'GET_INTEGRITY',
        }),
      );
      expect(body.code).toBe(code);
      expect((body as Record<string, unknown>).remediation).toBeUndefined();
    },
  );

  // Support chat + "GoGoCash updates": the app and the admin inbox pick their
  // copy (and whether support chat is switched off) from `code`. Stripping it
  // turned every coded 404 — CONTEXT_NOT_FOUND, ATTACHMENTS_DISABLED — into
  // the bare 404 the app reads as "support chat is off".
  it.each([...SUPPORT_CHAT_ERROR_CODES, ...NOTIFICATION_CAMPAIGN_ERROR_CODES])(
    'given the contract error code %s > then surfaces the code and nothing else extra',
    (code) => {
      const { body } = invoke(
        new ForbiddenException({
          statusCode: 403,
          code,
          message: 'Refused.',
          until: '2026-10-01T00:00:00.000Z',
          thread_id: 'must-not-leak',
        }),
        '/support/chat/messages',
      );
      expect(body.code).toBe(code);
      expect(Object.keys(body).sort()).toEqual(
        ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
      );
    },
  );

  // Stress finding: body-parser rejects an oversized or malformed body with an
  // http-errors object (not an HttpException) before any route runs, and this
  // catch-all turned it into a 500 — a client error paged as a server fault.
  // body-parser's own message quotes the start of the request body
  // (`Unexpected token 's', "secret-tok"... is not valid JSON`), so the client
  // gets fixed text per status; only the server log keeps the original.
  it.each([
    [
      413,
      'entity.too.large',
      'request entity too large',
      'Request body too large.',
    ],
    [
      400,
      'entity.parse.failed',
      'Unexpected token \'s\', "secret-tok"... is not valid JSON',
      'Malformed request body.',
    ],
    [
      415,
      'charset.unsupported',
      'unsupported charset "SECRET-7"',
      'Unsupported request body encoding.',
    ],
    [
      403,
      'entity.verify.failed',
      'secret-token failed verification',
      'Request rejected.',
    ],
  ])(
    'given a body-parser %i (%s) > then keeps the client status with fixed text, never its message',
    (status, type, message, fixed) => {
      const error = Object.assign(new Error(message), {
        status,
        statusCode: status,
        expose: true,
        type,
        body: '{"secret":"must-not-leak"}',
      });
      const errorLog = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      try {
        const { status: sent, body } = invoke(error, '/support/chat/messages');
        expect(sent).toBe(status);
        expect(body).toEqual({
          statusCode: status,
          message: fixed,
          timestamp: expect.any(String),
          path: '/support/chat/messages',
        });
        expect(JSON.stringify(body).toLowerCase()).not.toContain('secret');
        // The log gets status, the http-errors type and the safe URL only:
        // the message (and the stack, which repeats it) quotes the body.
        expect(errorLog).toHaveBeenCalledTimes(1);
        expect(errorLog.mock.calls[0]).toEqual([
          `POST /support/chat/messages → ${status} (${type})`,
        ]);
        expect(JSON.stringify(errorLog.mock.calls)).not.toContain(message);
        expect(JSON.stringify(errorLog.mock.calls).toLowerCase()).not.toContain(
          'secret',
        );
      } finally {
        errorLog.mockRestore();
      }
    },
  );

  it('given an exposed 4xx whose type is not a plain http-errors label > then logs no type', () => {
    const errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      invoke(
        Object.assign(new Error('bad'), {
          status: 400,
          expose: true,
          type: 'secret-token "x" is not valid JSON',
        }),
        '/json',
      );
      expect(errorLog.mock.calls[0]).toEqual(['POST /json → 400 (untyped)']);
    } finally {
      errorLog.mockRestore();
    }
  });

  it.each([
    ['an unexposed 4xx', { status: 400, statusCode: 400, expose: false }],
    ['an exposed 5xx', { status: 503, statusCode: 503, expose: true }],
    ['a non-numeric status', { status: '413', expose: true }],
  ])(
    'given %s from a library > then it is still a sanitised 500',
    (_l, extra) => {
      const { status, body } = invoke(
        Object.assign(new Error('mongodb://user:pass@host leaked'), extra),
      );
      expect(status).toBe(500);
      expect(body.message).toBe('Internal server error');
    },
  );

  it('given a Play Integrity refusal > then no verdict internals leak alongside the code', () => {
    const { body } = invoke(
      new ForbiddenException({
        code: 'PLAY_INTEGRITY_FAILED',
        message: 'Device check.',
        reasons: ['CERT_MISMATCH'],
        nonce: 'must-not-leak',
      }),
    );
    expect(Object.keys(body).sort()).toEqual(
      ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
    );
  });

  it('given a request url carrying a postback secret > then never logs or echoes the secret value', () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    const { body } = invoke(
      new UnauthorizedException('Invalid postback token'),
      '/involve/postback?token=super-secret-value&conversion_id=99',
    );

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const loggedMessage = errorSpy.mock.calls[0][0];
    expect(loggedMessage).not.toContain('super-secret-value');
    expect((body as Record<string, unknown>).path).not.toContain(
      'super-secret-value',
    );

    errorSpy.mockRestore();
  });
});
