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
  MISSING_ORDER_ALREADY_CLAIMED_CODE,
  MISSING_ORDER_ALREADY_TRACKED_CODE,
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  SOLANA_WITHDRAW_ERROR_CODES,
  SUPPORT_CHAT_ERROR_CODES,
} from '@gogocash/contracts';

import { decideWithdrawCommandReplay } from '../withdraw/withdraw-command-replay';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';
import { offerDeleteBlockedBody } from '../offer/offer-delete-guard';
import {
  assertCashbackAllowedAnswered,
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  CASHBACK_ALLOWED_UNANSWERED,
  cashbackAllowedAnswerToSave,
} from '../offer/cashback-allowed';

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

  describe('#3113 returned bank transfer', () => {
    it.each(['PAYOUT_ACCOUNT_RETURNED', 'PAYOUT_CORRECTION_ACCOUNT_AMBIGUOUS'])(
      'given %s > then the app receives the code and the message, nothing else',
      (code) => {
        const { status, body } = invoke(
          new ConflictException({
            code,
            message: 'Fix the bank details first.',
            account_number: '1234567890',
          }),
          '/withdraw/bank-transfer',
        );

        expect(status).toBe(409);
        expect(body.code).toBe(code);
        expect(body.message).toBe('Fix the bank details first.');
        expect(body).not.toHaveProperty('account_number');
      },
    );
  });

  describe('#3094 repeat missing-order claims', () => {
    it.each(['approved', 'pending', 'rejected'])(
      'given MISSING_ORDER_ALREADY_TRACKED with tracked_status %s > then surfaces the code and that status only',
      (trackedStatus) => {
        const { status, body } = invoke(
          new ConflictException({
            code: MISSING_ORDER_ALREADY_TRACKED_CODE,
            tracked_status: trackedStatus,
            message: 'This order is already tracked.',
            conversion_id: 676970821,
            user_id: '694e422de1e210338c1d2b65',
          }),
          '/offer/saveMissingOrder',
        );

        expect(status).toBe(409);
        expect(body).toEqual({
          statusCode: 409,
          code: 'MISSING_ORDER_ALREADY_TRACKED',
          tracked_status: trackedStatus,
          message: 'This order is already tracked.',
          timestamp: expect.any(String),
          path: '/offer/saveMissingOrder',
        });
      },
    );

    it.each(['paid', 'APPROVED', '<b>approved</b>', 42, null])(
      'given a tracked_status outside the closed set (%p) > then drops it but keeps the code',
      (trackedStatus) => {
        const { body } = invoke(
          new ConflictException({
            code: MISSING_ORDER_ALREADY_TRACKED_CODE,
            tracked_status: trackedStatus,
            message: 'This order is already tracked.',
          }),
        );

        expect(body.code).toBe('MISSING_ORDER_ALREADY_TRACKED');
        expect(body).not.toHaveProperty('tracked_status');
      },
    );

    it('given MISSING_ORDER_ALREADY_CLAIMED > then surfaces the code and never a tracked_status', () => {
      const { status, body } = invoke(
        new ConflictException({
          code: MISSING_ORDER_ALREADY_CLAIMED_CODE,
          tracked_status: 'approved',
          message: 'You already filed a claim for this order.',
          claim_id: 'mo-0',
        }),
      );

      expect(status).toBe(409);
      expect(body.code).toBe('MISSING_ORDER_ALREADY_CLAIMED');
      expect(body.message).toBe('You already filed a claim for this order.');
      expect(body).not.toHaveProperty('tracked_status');
      expect(body).not.toHaveProperty('claim_id');
    });

    it('given a different allowlisted code carrying tracked_status > then drops it', () => {
      const { body } = invoke(
        new ConflictException({
          code: 'WITHDRAW_METHOD_DUPLICATE',
          tracked_status: 'approved',
          message: 'dup',
        }),
      );

      expect(body).not.toHaveProperty('tracked_status');
    });
  });

  it('given a programme delete blocked by its history > then the admin gets the code and the message (#3112)', () => {
    const { status, body } = invoke(
      new ConflictException(
        offerDeleteBlockedBody({ orders: true, taps: false, claims: true }),
      ),
      '/offer/66f000000000000000000001',
    );
    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: 'OFFER_DELETE_BLOCKED',
      message:
        'This programme cannot be deleted because it has orders and missing-order claims. Deleting it would break those records. Switch it Off instead: members stop seeing it and its history stays.',
      timestamp: expect.any(String),
      path: '/offer/66f000000000000000000001',
    });
  });

  // #3112: the admin review page and brand page read this code to say why an
  // approve or switch-on was refused. Only the code and message pass.
  it('given an unanswered cashback question on a go-live write > then surfaces only its code and message', () => {
    let refusal: unknown;
    try {
      assertCashbackAllowedAnswered(null);
    } catch (error) {
      refusal = error;
    }

    const { status, body } = invoke(refusal, '/admin/offer/abc/approve');

    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: CASHBACK_ALLOWED_UNANSWERED,
      message:
        'Answer "Partner allows cashback" (Yes or No) before this programme can be approved or switched on.',
      timestamp: expect.any(String),
      path: '/admin/offer/abc/approve',
    });
  });

  // #3112 review M1: approve refuses to change a stored answer and points the
  // admin to the brand page. Only the code and message pass.
  it('given a go-live write with a different answer than the stored one > then surfaces only its code and message', () => {
    let refusal: unknown;
    try {
      cashbackAllowedAnswerToSave(false, true);
    } catch (error) {
      refusal = error;
    }

    const { status, body } = invoke(refusal, '/admin/offer/abc/approve');

    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: CASHBACK_ALLOWED_ALREADY_ANSWERED,
      message:
        'Change "Partner allows cashback" on the brand page. Approving or attaching cannot change an answer that is already saved.',
      timestamp: expect.any(String),
      path: '/admin/offer/abc/approve',
    });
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

  // Solana USDC rail, contract v0 §7 part (b): one round trip per §7.2 and
  // §7.3 row. The code and the row's own extras survive, each validated; a
  // wallet, a recipient or any other field never rides along.
  describe('Solana USDC rail codes (contract v0 §7.2, §7.3)', () => {
    const WALLET = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
    const ROW_ID = 'cddbbad6db231771bc0060be';
    const ROWS: ReadonlyArray<
      readonly [string, number, Readonly<Record<string, unknown>>]
    > = [
      // §7.2, member routes.
      ['SOLANA_CURRENCY_UNSUPPORTED', 400, {}],
      [
        'SOLANA_AMOUNT_OUT_OF_RANGE',
        400,
        {
          reason: 'below_minimum',
          min_payout_atomic: '1000000',
          max_payout_atomic: '5000000',
        },
      ],
      ['SOLANA_INSUFFICIENT_BALANCE', 400, {}],
      ['SOLANA_RECIPIENT_INVALID', 400, {}],
      ['SOLANA_IDEMPOTENCY_KEY_INVALID', 400, {}],
      ['SOLANA_INVALID_ID', 400, {}],
      ['SOLANA_ADDRESS_MISMATCH', 400, { reason: 'consent_address_mismatch' }],
      [
        'SOLANA_SIGNED_MESSAGE_MISMATCH',
        400,
        { reason: 'consent_message_mismatch' },
      ],
      [
        'SOLANA_SIGNATURE_INVALID',
        400,
        { reason: 'consent_signature_invalid' },
      ],
      ['SOLANA_CHALLENGE_NOT_FOUND', 404, {}],
      ['SOLANA_WITHDRAWAL_NOT_FOUND', 404, {}],
      ['SOLANA_ACTIVE_CLAIM', 409, { active_withdrawal_id: ROW_ID }],
      ['SOLANA_RECIPIENT_IN_USE', 409, {}],
      ['SOLANA_RECIPIENT_NOT_ALLOWED', 409, {}],
      ['SOLANA_DAILY_LIMIT', 409, {}],
      ['SOLANA_QUOTE_CHANGED', 409, {}],
      ['SOLANA_CHALLENGE_CONSUMED', 409, { reason: 'consent_already_used' }],
      ['IDEMPOTENCY_KEY_EFFECT_MISMATCH', 409, {}],
      ['SOLANA_CONFLICT', 409, {}],
      ['SOLANA_CHALLENGE_EXPIRED', 410, { reason: 'consent_expired' }],
      ['SOLANA_RAIL_UNAVAILABLE', 503, { unavailable_reason: 'disabled' }],
      ['SOLANA_QUOTE_UNAVAILABLE', 503, {}],
      ['SOLANA_OUTCOME_UNKNOWN', 503, { withdrawal_id: ROW_ID }],
      [
        'SOLANA_RELEASE_NOT_PROVABLE',
        503,
        { failed_conditions: ['mainnet_release_disabled'] },
      ],
      ['SOLANA_WALLET_FROZEN', 403, {}],
      // §7.3, admin refusals.
      ['SOLANA_ADMIN_REASON_INVALID', 400, {}],
      ['SOLANA_ALLOWLIST_WALLET_INVALID', 400, {}],
      ['SOLANA_ALLOWLIST_ENTRY_NOT_FOUND', 404, {}],
      ['SOLANA_ALLOWLIST_ENTRY_EXISTS', 409, {}],
      ['SOLANA_ADMIN_STATE_CONFLICT', 409, { claim_state: 'needs_review' }],
      ['SOLANA_ADMIN_ACK_MISMATCH', 409, {}],
      ['SOLANA_LATCH_NOT_SET', 409, {}],
    ];

    it('given the contract code list > then the round-trip table covers every code exactly once', () => {
      expect(ROWS.map(([code]) => code).sort()).toEqual(
        [...SOLANA_WITHDRAW_ERROR_CODES].sort(),
      );
    });

    it.each(ROWS)(
      'given %s (%i) > then surfaces the code and its validated extras, and drops the wallet',
      (code, status, extras) => {
        const { status: sent, body } = invoke(
          new HttpException(
            {
              statusCode: status,
              code,
              message: 'Refused.',
              ...extras,
              wallet: WALLET,
              recipient: WALLET,
              signature: WALLET,
              internal_cause: 'not_allowlisted',
            },
            status,
          ),
          '/withdraw/solana/withdrawals',
        );
        expect(sent).toBe(status);
        expect(body).toEqual({
          statusCode: status,
          code,
          message: 'Refused.',
          ...extras,
          timestamp: expect.any(String),
          path: '/withdraw/solana/withdrawals',
        });
      },
    );

    it.each([
      ['SOLANA_ACTIVE_CLAIM', 'active_withdrawal_id', ROW_ID.toUpperCase()],
      ['SOLANA_ACTIVE_CLAIM', 'active_withdrawal_id', WALLET],
      ['SOLANA_ACTIVE_CLAIM', 'active_withdrawal_id', { $oid: ROW_ID }],
      ['SOLANA_OUTCOME_UNKNOWN', 'withdrawal_id', ROW_ID.slice(1)],
      ['SOLANA_RAIL_UNAVAILABLE', 'unavailable_reason', 'not_allowlisted'],
      ['SOLANA_RAIL_UNAVAILABLE', 'unavailable_reason', 'Disabled'],
      ['SOLANA_RAIL_UNAVAILABLE', 'unavailable_reason', null],
      ['SOLANA_AMOUNT_OUT_OF_RANGE', 'reason', 'consent_expired'],
      ['SOLANA_AMOUNT_OUT_OF_RANGE', 'min_payout_atomic', '01000000'],
      ['SOLANA_AMOUNT_OUT_OF_RANGE', 'min_payout_atomic', '-1'],
      ['SOLANA_AMOUNT_OUT_OF_RANGE', 'max_payout_atomic', 5000000],
      [
        'SOLANA_AMOUNT_OUT_OF_RANGE',
        'max_payout_atomic',
        '18446744073709551616',
      ],
      ['SOLANA_ADDRESS_MISMATCH', 'reason', 'consent_expired'],
      ['SOLANA_CHALLENGE_EXPIRED', 'reason', 'below_minimum'],
      ['SOLANA_RELEASE_NOT_PROVABLE', 'failed_conditions', []],
      [
        'SOLANA_RELEASE_NOT_PROVABLE',
        'failed_conditions',
        'mainnet_release_disabled',
      ],
      [
        'SOLANA_RELEASE_NOT_PROVABLE',
        'failed_conditions',
        ['P5_receipt_present', 'P1_genesis_mismatch'],
      ],
      [
        'SOLANA_RELEASE_NOT_PROVABLE',
        'failed_conditions',
        ['P1_genesis_mismatch', 'P1_genesis_mismatch'],
      ],
      ['SOLANA_RELEASE_NOT_PROVABLE', 'failed_conditions', [WALLET]],
      ['SOLANA_ADMIN_STATE_CONFLICT', 'claim_state', 'pending'],
      ['SOLANA_ADMIN_STATE_CONFLICT', 'claim_state', 'SENDING'],
    ])(
      'given %s with an invalid %s > then drops that extra and keeps the code',
      (code, field, value) => {
        const { body } = invoke(
          new HttpException({ statusCode: 409, code, [field]: value }, 409),
          '/withdraw/solana/withdrawals',
        );
        expect(body.code).toBe(code);
        expect(body).not.toHaveProperty(field);
      },
    );

    it('given valid edge values > then passes the u64 maximum and the full ordered condition list', () => {
      const conditions = [
        'mainnet_release_disabled',
        'deployment_mismatch',
        'wire_decode_mismatch',
        'P1_genesis_mismatch',
        'P2_blockhash_still_valid',
        'P3_expiry_not_passed',
        'P4_signature_succeeded',
        'P5_receipt_present',
      ];
      expect(
        invoke(
          new HttpException(
            {
              code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
              reason: 'exceeds_u64',
              min_payout_atomic: '0',
              max_payout_atomic: '18446744073709551615',
            },
            400,
          ),
        ).body,
      ).toMatchObject({
        min_payout_atomic: '0',
        max_payout_atomic: '18446744073709551615',
      });
      expect(
        invoke(
          new HttpException(
            {
              code: 'SOLANA_RELEASE_NOT_PROVABLE',
              failed_conditions: conditions,
            },
            503,
          ),
        ).body.failed_conditions,
      ).toEqual(conditions);
    });

    it.each([
      ['SOLANA_CONFLICT', { active_withdrawal_id: ROW_ID }],
      ['SOLANA_DAILY_LIMIT', { unavailable_reason: 'disabled' }],
      ['SOLANA_RECIPIENT_IN_USE', { reason: 'consent_expired' }],
      ['WITHDRAW_METHOD_DUPLICATE', { active_withdrawal_id: ROW_ID }],
      ['RATE_LIMITED', { unavailable_reason: 'paused' }],
    ])(
      'given %s carrying an extra that only another row lists > then drops it',
      (code, extras) => {
        const { body } = invoke(
          new HttpException({ statusCode: 409, code, ...extras }, 409),
        );
        expect(body.code).toBe(code);
        for (const field of Object.keys(extras)) {
          expect(body).not.toHaveProperty(field);
        }
      },
    );

    // Contract-mandated (§7 part (a)): the bank lane's existing replay
    // mismatch now reaches the client with its code. The app deliberately
    // does not branch on it (apps/app staleWithdrawCommand.ts), so the copy
    // and the retry behaviour are unchanged.
    it('given the bank lane idempotency mismatch > then the 409 now carries IDEMPOTENCY_KEY_EFFECT_MISMATCH', () => {
      const decision = decideWithdrawCommandReplay({
        storedEffectHash: 'a'.repeat(64),
        incomingEffectHash: 'b'.repeat(64),
        storedStatus: 'pending',
      });
      if (decision.kind !== 'conflict') throw new Error('expected a conflict');
      // Built exactly as WithdrawService.createBankTransfer throws it.
      const { status, body } = invoke(
        new ConflictException({
          statusCode: 409,
          code: decision.code,
          message: decision.message,
        }),
        '/withdraw/bank-transfer',
      );
      expect(status).toBe(409);
      expect(body).toEqual({
        statusCode: 409,
        code: 'IDEMPOTENCY_KEY_EFFECT_MISMATCH',
        message: decision.message,
        timestamp: expect.any(String),
        path: '/withdraw/bank-transfer',
      });
    });
  });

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
