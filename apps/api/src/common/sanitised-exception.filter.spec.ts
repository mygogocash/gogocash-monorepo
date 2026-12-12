import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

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
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE,
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
  DAILY_CHECKIN_ERROR_CODES,
  NOTIFICATION_CAMPAIGN_ERROR_CODES,
  SUPPORT_CHAT_ERROR_CODES,
} from '@gogocash/contracts';

import { SanitisedExceptionFilter } from './sanitised-exception.filter';
import { AUTH_FLOW_ERROR_CODES } from '../auth/auth-flow-error-codes';
import { FEATURE_ERROR_CODES } from './feature-error-codes';
import { selfVoidedWithdrawConflict } from '../withdraw/withdraw-dual-payout';
import { offerDeleteBlockedBody } from '../offer/offer-delete-guard';
import { compensationNotForOrderOffRefusal } from '../admin/rewards/compensation-order';
import {
  assertCashbackAllowedAnswered,
  CASHBACK_ALLOWED_ALREADY_ANSWERED,
  CASHBACK_ALLOWED_UNANSWERED,
  cashbackAllowedAnswerToSave,
} from '../offer/cashback-allowed';
import {
  assertMemberRateForGoLive,
  MEMBER_RATE_MISSING,
} from '../offer/member-rate-rule';
import {
  enforceMemberRateCeiling,
  MEMBER_RATE_ABOVE_PARTNER,
} from '../offer/member-rate-refusal';
import {
  PROGRAMME_RULES_MISSING,
  PROGRAMME_RULES_PROHIBIT_CASHBACK,
  programmeRulesConflict,
  programmeRulesGoLiveBlock,
} from '../programme-rules/programme-rules.policy';
import {
  PARTNER_REVERSAL_OPEN_CODE,
  PARTNER_REVERSAL_OPEN_MESSAGE,
} from '../withdraw/partner-reversal-line';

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

const API_SRC = resolve(__dirname, '..');

/**
 * Auth-flow codes with no API throw site yet. Empty since #4438: the API now
 * throws PHONE_SIGN_IN_STALE from `auth.service.ts` (recycled-phone freshness).
 */
const NO_THROW_SITE_YET: ReadonlySet<string> = new Set([]);

/**
 * #4417: the step-up refusals of the add routes and the email-change step 1
 * (ADD_SIGN_IN_STEP_UP_ENABLED=1). They are allowlisted through
 * AUTH_FLOW_ERROR_CODES; this literal pins them, so a dropped code fails here.
 */
const IDENTITY_STEP_UP_ERROR_CODES = [
  'PROOF_PURPOSE_INVALID',
  'PROOF_METHOD_REQUIRED',
  'SUPPORT_REQUIRED',
  'FRESH_SIGN_IN_REQUIRED',
  'USE_EMAIL_CODE',
  'SIGN_IN_MISMATCH',
  'PROOF_METHOD_NOT_AVAILABLE',
  'FRESH_EMAIL_CODE_REQUIRED',
  'NO_CURRENT_EMAIL',
  'CURRENT_EMAIL_MISMATCH',
  'ADD_SIGN_IN_PROOF_REQUIRED',
  'ADD_PHONE_PROOF_REQUIRED',
] as const;

/**
 * Every auth-flow code, pinned as a literal (#4417): adding or dropping one in
 * auth-flow-error-codes.ts fails until this list changes in the same commit.
 */
const PINNED_AUTH_FLOW_ERROR_CODES = [
  'SOCIAL_LINK_IDENTITY_TAKEN',
  'CURRENT_PHONE_PROOF_REQUIRED',
  'CURRENT_EMAIL_PROOF_REQUIRED',
  'FRESH_EMAIL_CODE_REQUIRED',
  'NEW_EMAIL_CODE_REQUIRED',
  'NO_CURRENT_PHONE',
  'CURRENT_PHONE_MISMATCH',
  'PHONE_SIGN_IN_STALE',
  'FRESH_PHONE_CODE_REQUIRED',
  'ADD_PHONE_PROOF_REQUIRED',
  'SUPPORT_REQUIRED',
  'MEMBER_CHANGED_DURING_SAVE',
  'SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED',
  'SOCIAL_LINK_PROVIDER_MISMATCH',
  'SOCIAL_UNLINK_NOT_LINKED',
  'SOCIAL_UNLINK_PRIMARY_METHOD',
  'SOCIAL_UNLINK_LAST_METHOD',
  'AGE_ATTESTATION_REQUIRED',
  'PHONE_LINK_REQUIRED',
  'EMAIL_LINK_REQUIRED',
  'MERGED_SIGN_IN_REFUSED',
  'NO_CURRENT_EMAIL',
  'CURRENT_EMAIL_MISMATCH',
  'CURRENT_PASSWORD_MISMATCH',
  'FRESH_PASSWORD_SIGN_IN_REQUIRED',
  'NEW_EMAIL_PASSWORD_REQUIRED',
  'EMAIL_ALREADY_LINKED',
  'EMAIL_UNCHANGED',
  'TERMS_REACCEPTANCE_REQUIRED',
  'PROOF_PURPOSE_INVALID',
  'PROOF_METHOD_REQUIRED',
  'FRESH_SIGN_IN_REQUIRED',
  'USE_EMAIL_CODE',
  'SIGN_IN_MISMATCH',
  'PROOF_METHOD_NOT_AVAILABLE',
  'ADD_SIGN_IN_PROOF_REQUIRED',
  'LINE_ACCOUNT_CONFLICT',
] as const;

/**
 * #4558: the app-authored feature codes a client branches on, pinned as a literal:
 * adding or dropping one in feature-error-codes.ts fails until this list
 * changes in the same commit.
 */
const PINNED_FEATURE_ERROR_CODES = [
  'MINT_IDENTITY_INVALID',
  'OFFER_NOT_ACTIVE',
  'OFFER_NOT_AVAILABLE',
  'OFFER_MANUAL_NO_PROVIDER',
  'AFFILIATE_DESTINATION_UNVERIFIED',
  'INVOLVE_MINT_QUOTA_RATIONED',
  'GOTOTRACK_DISABLED',
  'IDEMPOTENCY_KEY_ALREADY_SETTLED',
  'IN_FLIGHT',
  'REQUEST_KEY_REUSED',
  'REQUEST_ALREADY_SAVED',
  'OPERATION_IN_PROGRESS',
  'OPERATION_FAILED_EARLIER',
  'DAILY_POINTS_RUN_IN_PROGRESS',
  'POLICY_CATEGORY_REVISION_CONFLICT',
  'QUEST_REFERRAL_CAP_REQUIRED',
  'QUEST_REFERRAL_TASK_DUPLICATE',
  'QUEST_TASK_CONFIG_FROZEN',
  'QUEST_CONFIG_REVISION_CONFLICT',
  'ADMIN_ACTOR_PRECONDITION_FAILED',
  'ADMIN_ROLE_CHANGED',
  'ADMIN_SCOPE_CHANGED',
  'CATALOG_PRODUCT_CHANGED',
  'REFERRAL_PROGRAMME_CHANGED',
  'WITHDRAW_MCB_ROW_VOIDED',
  'PAYOUT_WALLET_NOT_SIGN_IN_WALLET',
  'PAYOUT_WALLET_PROOF_REQUIRED',
  'PAYOUT_WALLET_COOLDOWN',
  'MEMBER_WALLET_FROZEN',
  'MEMBER_ACCOUNT_CLOSED',
  'MEMBER_ACCOUNT_DISABLED',
  'ADMIN_SELF_CREDIT_REFUSED',
  'MEMBER_ACCOUNT_MERGED',
  'MEMBER_MERGE_MYCASHBACK_HQ_ONLY',
  'MEMBER_MERGE_REPLAY_OUT_OF_SCOPE',
  'MEMBER_RATE_ABOVE_PARTNER',
  'UPSIZE_MAX_CAP_CURRENCY_REQUIRED',
  'PARTNER_CURRENCY_NOT_HELD',
  'REWARD_OVER_CAP',
  'REWARD_BATCH_DISABLED',
  'REWARD_SCHEDULE_DISABLED',
  'POINT_GRANT_SCHEDULE_DISABLED',
  'REWARD_ALREADY_PAID',
  'REWARD_NOT_SCHEDULED',
  'REWARD_KEY_RELEASE_REASON_REQUIRED',
  'REWARD_KEY_NEVER_REFUSED',
  'REWARD_KEY_ALREADY_RELEASED',
  'REWARD_KEY_RELEASE_BY_ASKER',
  'REWARD_KEY_PAID',
  'REWARD_KEY_RELEASED',
  'REWARD_KEY_HELD_FOR_ANOTHER_MEMBER',
  'GLOBAL_SETTING_COUNTRY_SCOPED',
  'EMAIL_COUNTS_COUNTRY_SCOPED',
  'EMAIL_COUNTS_INDEX_NOT_READY',
  'INVITE_CODE_JOURNEYS_INDEX_NOT_READY',
  'USER_NOT_FOUND',
  'MEMBERSHIP_TIER_REVENUECAT_MAPPED',
  'BRAND_JOIN_DIFFERENT_BRANDS',
  'BRAND_JOIN_CAMPAIGN_NOT_FOUND',
  'BRAND_JOIN_LINK_HELD',
  'BRAND_JOIN_COUNTRY_NOT_IN_CAMPAIGN',
  'BRAND_JOIN_COUNTRY_LEFT_OUT',
  'BRAND_JOIN_BRAND_NOT_FOUND',
  'BRAND_JOIN_WORLDWIDE_BRAND_FOR_COUNTRY_TEAM',
  'BRAND_JOIN_BRAND_SWITCHED_OFF',
  'BRAND_JOIN_CHANGED',
  'BRAND_JOIN_REQUEST_REUSED',
  'BRAND_JOIN_REPLAY_OUT_OF_SCOPE',
  'BRAND_JOIN_NOT_FOUND',
  'BRAND_JOIN_UNDO_CHANGED',
  'GROUPING_UNDO_SPLITS_CAMPAIGN',
  'CASHBACK_REQUEST_OWNER_CONFLICT',
  'EMAIL_TEMPLATE_NOT_FOUND',
  'EMAIL_PREVIEW_LOCALE_INVALID',
  'EMAIL_PREVIEW_FORMAT_INVALID',
  'PDPA_EXPORT_EMAIL_UNCONFIRMED',
  'CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN',
  'COMPENSATION_NOT_FOR_ORDER_OFF',
  'PROBLEM_REPORT_TOO_LARGE',
  'PROBLEM_REPORT_NOT_REDACTED',
  'PROBLEM_REPORT_NOT_CONFIGURED',
  'PROBLEM_REPORT_DAILY_LIMIT',
  'PROBLEM_REPORT_SEND_FAILED',
  'PROBLEM_REPORT_SEND_UNCONFIRMED',
  'ADMIN_ACCESS_NOT_WHITELISTED',
  'ADMIN_ACCESS_ALREADY_WHITELISTED',
  'ADMIN_MCP_SENSITIVE_ACTION_CLOSED',
  'ADMIN_MCP_ACTION_OFF',
  'ADMIN_MCP_ACTION_PRODUCTION',
  'ADMIN_MCP_ACTION_UNAPPROVED',
  'ADMIN_MCP_ACTION_OVER_LIMIT',
] as const;

/** Non-spec TypeScript files under apps/api/src, found recursively. */
function listApiSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      out.push(...listApiSourceFiles(fullPath));
    } else if (entry.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(entry)) {
      out.push(fullPath);
    }
  }
  return out;
}

/**
 * Names declared as `const NAME = 'VALUE'` in the API source, keyed by VALUE, so
 * a code sent as `code: NAME` counts as thrown (#4558).
 */
function apiCodeConstantNames(): Map<string, string[]> {
  const namesByValue = new Map<string, string[]>();
  for (const filePath of listApiSourceFiles(API_SRC)) {
    const text = readFileSync(filePath, 'utf8');
    for (const match of text.matchAll(/\bconst\s+(\w+)\s*=\s*'(\w+)'/g)) {
      const names = namesByValue.get(match[2]) ?? [];
      namesByValue.set(match[2], [...names, match[1]]);
    }
  }
  return namesByValue;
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

  it('given the admin forwarder refusal > then surfaces the ADMIN_FORWARDER_REQUIRED code', () => {
    const { status, body } = invoke(
      new ForbiddenException({
        code: 'ADMIN_FORWARDER_REQUIRED',
        message: 'm',
      }),
    );
    expect(status).toBe(403);
    expect(body.code).toBe('ADMIN_FORWARDER_REQUIRED');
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

  // #6834 step 2: the GoGoSpend slip read and bank link are gone, and no route
  // throws these codes any more, so they left the allowlist with them.
  it.each([
    'SLIP_NO_QR',
    'SLIP_OCR_EMPTY',
    'NOT_A_SLIP',
    'TOO_LARGE',
    'BAD_AMOUNT',
    'BANK_LINK_UNAVAILABLE',
  ])('given the removed GoGoSpend code %s > then it stays stripped', (code) => {
    const { body } = invoke(
      new UnprocessableEntityException({ statusCode: 422, code }),
    );
    expect(body).not.toHaveProperty('code');
  });

  it('given the app update refusal > then keeps 401, the stable code and the message', () => {
    // Sign-in refuses a staging-project token with this code, and the app asks
    // for an update. The code must survive the sanitiser, or the app cannot
    // tell this refusal from a generic 401.
    const { status, body } = invoke(
      new UnauthorizedException({
        code: 'APP_UPDATE_REQUIRED',
        message: 'm',
      }),
    );

    expect(status).toBe(401);
    expect(body.code).toBe('APP_UPDATE_REQUIRED');
    expect(body.message).toBe('m');
  });

  it.each([...IDENTITY_STEP_UP_ERROR_CODES])(
    'given the identity step-up refusal %s (#4417) > then surfaces only its code and message',
    (code) => {
      const { status, body } = invoke(
        new BadRequestException({
          code,
          message: 'Confirm it is you, then try again.',
          reauth_proof: 'must-not-leak',
        }),
        '/auth/reauth/add-sign-in',
      );

      expect(status).toBe(400);
      expect(body.code).toBe(code);
      expect(body.message).toBe('Confirm it is you, then try again.');
      expect(Object.keys(body).sort()).toEqual(
        ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
      );
    },
  );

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

  describe('a row whose own MyCashback void stamp is set (#4809)', () => {
    it.each(['admin', 'member'] as const)(
      'given the %s refusal > then the client receives the code and the message, nothing else',
      (audience) => {
        const error = selfVoidedWithdrawConflict(audience);
        const { status, body } = invoke(error, '/withdraw/payout-details');

        expect(status).toBe(409);
        expect(body.code).toBe('WITHDRAW_MCB_ROW_VOIDED');
        expect(body.message).toBe(
          (error.getResponse() as { message: string }).message,
        );
        expect(Object.keys(body).sort()).toEqual(
          ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
        );
      },
    );
  });

  describe('#3094 repeat missing-order claims', () => {
    it.each(['approved', 'pending', 'rejected'])(
      'given MISSING_ORDER_ALREADY_TRACKED with tracked_status %s > then surfaces the code and that status only',
      (trackedStatus) => {
        const { status, body } = invoke(
          new ConflictException({
            code: 'MISSING_ORDER_ALREADY_TRACKED',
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
            code: 'MISSING_ORDER_ALREADY_TRACKED',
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
          code: 'MISSING_ORDER_ALREADY_CLAIMED',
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

  it('given a brand delete blocked by its links (#2875) > then the admin gets the code, and the counts stay server-side', () => {
    const { status, body } = invoke(
      new ConflictException({
        code: 'BRAND_DELETE_BLOCKED',
        message: 'This brand cannot be deleted.',
        linked_offer_count: 2,
        live_linked_offer_count: 1,
        active_grouping_ids: ['g1'],
      }),
      '/brand/66f000000000000000000002',
    );
    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: 'BRAND_DELETE_BLOCKED',
      message: 'This brand cannot be deleted.',
      timestamp: expect.any(String),
      path: '/brand/66f000000000000000000002',
    });
  });

  // #3054: the admin field shows this refusal beside the Shop now page. Only the
  // code and the message pass.
  it('given a refused Shop now page > then the admin gets the code and the message', () => {
    const message =
      "This page lives after the # in the link, which is not stored. Paste the page's own link.";
    const { status, body } = invoke(
      new BadRequestException({ code: 'SHOP_NOW_PAGE_REFUSED', message }),
      '/admin/update-offer/66f000000000000000000003',
    );
    expect(status).toBe(400);
    expect(body).toEqual({
      statusCode: 400,
      code: 'SHOP_NOW_PAGE_REFUSED',
      message,
      timestamp: expect.any(String),
      path: '/admin/update-offer/66f000000000000000000003',
    });
  });

  // #3107 D3-B follow-up 2: an admin write that would move a taken-back order off
  // approved is refused with this code. Only the code and the message pass.
  it('given an admin write refused for an open take-back > then the client gets the code and the message', () => {
    const path = '/admin/update-conversion/66f000000000000000000004';
    const { status, body } = invoke(
      new ConflictException({
        code: PARTNER_REVERSAL_OPEN_CODE,
        message: PARTNER_REVERSAL_OPEN_MESSAGE,
      }),
      path,
    );
    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: PARTNER_REVERSAL_OPEN_CODE,
      message: PARTNER_REVERSAL_OPEN_MESSAGE,
      timestamp: expect.any(String),
      path,
    });
  });

  // #5305: Remove flag on a flag the system set is refused with this code
  // (behind SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED). Only the code and the
  // message pass; the system's reason never does.
  it('given a Remove flag refused on a system flag > then the admin gets the code and the message, and nothing else', () => {
    const path = '/admin/transactions/66f000000000000000000005/flag';
    const message =
      'The system flagged this withdrawal, so the flag cannot be removed here.';
    const { status, body } = invoke(
      new ConflictException({
        code: 'TRANSACTION_SYSTEM_HOLD',
        message,
        flag_reason: 'chain_record_failed_after_external_submission',
      }),
      path,
    );
    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: 'TRANSACTION_SYSTEM_HOLD',
      message,
      timestamp: expect.any(String),
      path,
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

  // #3112 S4: a go-live write with no member rate. The admin shows the
  // message; only the code and message pass.
  it('given a go-live write with no member rate > then surfaces only its code and message', () => {
    let refusal: unknown;
    try {
      assertMemberRateForGoLive({ commission_store: 0 });
    } catch (error) {
      refusal = error;
    }

    const { status, body } = invoke(refusal, '/admin/offer/abc/approve');

    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: MEMBER_RATE_MISSING,
      message:
        "Set the member rate (Cashback) before this programme goes live. Without it customers see the partner's full rate.",
      timestamp: expect.any(String),
      path: '/admin/offer/abc/approve',
    });
  });

  // #4939: an admin save that raises a member rate above the partner limit.
  // The admin shows the message, which carries the numbers; only the code
  // and the message pass.
  it('given a save refused above the partner limit > then surfaces only its code and message', () => {
    let refusal: unknown;
    try {
      enforceMemberRateCeiling({
        mode: 'refuse',
        before: {
          commissions: [{ Commission: '4.2%' }],
          commission_store: 2.94,
        },
        after: { commissions: [{ Commission: '4.2%' }], commission_store: 4.9 },
        feePercent: 30,
        offerId: 'abc',
        path: 'update-offer',
      });
    } catch (error) {
      refusal = error;
    }

    const { status, body } = invoke(refusal, '/admin/update-offer/abc');

    expect(status).toBe(409);
    expect(body).toEqual({
      statusCode: 409,
      code: MEMBER_RATE_ABOVE_PARTNER,
      message:
        'Cashback 4.9% is above what the partner pays after our 30% fee. Set it to at most 2.94%.',
      timestamp: expect.any(String),
      path: '/admin/update-offer/abc',
    });
  });

  // #3130 slice D: a go-live write with no rules record, or rules that
  // prohibit cashback. Only the code and message pass.
  it.each([
    [PROGRAMME_RULES_MISSING, { operator: null, partnerTerms: null } as const],
    [
      PROGRAMME_RULES_PROHIBIT_CASHBACK,
      {
        operator: {
          sequence: 1,
          cashback: 'prohibited' as const,
          allowed_methods: [],
          prohibited_methods: ['cashback' as const],
          source_url: 'https://app.involve.asia/offers/4648',
          checked_on: new Date('2026-10-01T00:00:00Z'),
          recorded_at: new Date('2026-10-01T03:00:00Z'),
          recorded_by_label: 'ops',
          note: null,
          against_terms_hash: null,
        },
        partnerTerms: null,
      },
    ],
  ])(
    'given a go-live refusal %s > then surfaces only its code and message',
    (code, state) => {
      const block = programmeRulesGoLiveBlock(state);
      const { status, body } = invoke(
        programmeRulesConflict(block!),
        '/admin/offer/abc/approve',
      );

      expect(status).toBe(409);
      expect(body).toEqual({
        statusCode: 409,
        code,
        message: block!.message,
        timestamp: expect.any(String),
        path: '/admin/offer/abc/approve',
      });
    },
  );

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

  it.each([
    ['REWARDED_ADS_DOUBLE_UNAVAILABLE', new ForbiddenException({})],
    ['REWARDED_ADS_PERMIT_BUSY', new ConflictException({})],
  ] as const)(
    'given the rewarded-ad double code %s > then surfaces only the code and message',
    (code, template) => {
      const exception = new HttpException(
        { code, message: 'Refused.', grant_key: 'must-not-leak' },
        template.getStatus(),
      );
      const { status, body } = invoke(exception);
      expect(status).toBe(template.getStatus());
      expect(body.code).toBe(code);
      expect((body as Record<string, unknown>).grant_key).toBeUndefined();
    },
  );

  // v2 Home engagement: the app branches on each of these codes (unmount the
  // Daily Rewards card, hide the boost, reset the feed cursor), so each must
  // survive the filter with nothing beside it. (v2's REWARDED_ADS_PERMIT_BUSY
  // row belongs to the ad boost, which this port leaves out.)
  it.each([
    ['DAILY_CHECKIN_DISABLED', new NotFoundException({})],
    ['DAILY_CHECKIN_MISCONFIGURED', new ServiceUnavailableException({})],
    ['DAILY_CHECKIN_BOOST_UNAVAILABLE', new ForbiddenException({})],
    ['DAILY_CHECKIN_SUPERSEDED', new ConflictException({})],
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

  // #4542: the auth flow codes the app reads (auth-flow-error-codes.ts).
  it.each(AUTH_FLOW_ERROR_CODES)(
    'given the auth-flow code %s > then reaches the client as code',
    (code) => {
      const { body } = invoke(
        new BadRequestException({ code, message: 'Refused.' }),
      );
      expect(body.code).toBe(code);
    },
  );

  it('given the auth-flow code list > then it equals the pinned literal, so a deleted code fails (#4417)', () => {
    expect([...AUTH_FLOW_ERROR_CODES].sort()).toEqual(
      [...PINNED_AUTH_FLOW_ERROR_CODES].sort(),
    );
  });

  it('given an auth-flow refusal with extra fields > then the body keeps only the envelope keys', () => {
    const { body } = invoke(
      new BadRequestException({
        code: 'SUPPORT_REQUIRED',
        message: 'Refused.',
        reauth_proof: 'must-not-leak',
      }),
    );
    expect(body.code).toBe('SUPPORT_REQUIRED');
    expect(Object.keys(body).sort()).toEqual(
      ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
    );
  });

  // Internal reasons stay out of the allowlist and never reach the client.
  it.each(['PROOF_INVALID', 'PROOF_SUBJECT_MISMATCH'])(
    'given the internal reason %s > then stays stripped',
    (reason) => {
      const { body } = invoke(
        new BadRequestException({ code: reason, message: 'Refused.' }),
      );
      expect(body).not.toHaveProperty('code');
    },
  );

  it('given the auth-flow code list > then the API source throws each code but the allowance', () => {
    const thrown = new Set<string>();
    for (const filePath of listApiSourceFiles(API_SRC)) {
      const text = readFileSync(filePath, 'utf8');
      for (const code of AUTH_FLOW_ERROR_CODES) {
        if (new RegExp(`\\bcode:\\s*'${code}'`).test(text)) thrown.add(code);
      }
    }
    const unthrown = AUTH_FLOW_ERROR_CODES.filter(
      (code) => !thrown.has(code) && !NO_THROW_SITE_YET.has(code),
    );
    expect(unthrown).toEqual([]);
  });

  it('given the no-throw-site allowance > then each allowed code is still unthrown, so #4438 must drop it', () => {
    const thrown = new Set<string>();
    for (const filePath of listApiSourceFiles(API_SRC)) {
      const text = readFileSync(filePath, 'utf8');
      for (const code of NO_THROW_SITE_YET) {
        if (new RegExp(`\\bcode:\\s*'${code}'`).test(text)) thrown.add(code);
      }
    }
    expect([...thrown]).toEqual([]);
  });

  // #4558: app-authored feature codes a client branches on (feature-error-codes.ts).
  it.each(FEATURE_ERROR_CODES)(
    'given the feature code %s > then reaches the client as code',
    (code) => {
      const { body } = invoke(
        new BadRequestException({ code, message: 'Refused.' }),
      );
      expect(body.code).toBe(code);
    },
  );

  it('given a feature refusal with extra fields > then the body keeps only the envelope keys (#4558)', () => {
    const { body } = invoke(
      new ConflictException({
        code: 'POLICY_CATEGORY_REVISION_CONFLICT',
        message: 'Refused.',
        reference_counts: { unique_offers: 1 },
        id: 'must-not-leak',
      }),
    );
    expect(body.code).toBe('POLICY_CATEGORY_REVISION_CONFLICT');
    expect(Object.keys(body).sort()).toEqual(
      ['code', 'message', 'path', 'statusCode', 'timestamp'].sort(),
    );
  });

  it('given the feature code list > then it equals the pinned literal, so a deleted code fails (#4558)', () => {
    expect([...FEATURE_ERROR_CODES].sort()).toEqual(
      [...PINNED_FEATURE_ERROR_CODES].sort(),
    );
  });

  it('given the feature code list > then the API source throws each code (#4558)', () => {
    const constantNames = apiCodeConstantNames();
    const thrown = new Set<string>();
    for (const filePath of listApiSourceFiles(API_SRC)) {
      const text = readFileSync(filePath, 'utf8');
      for (const code of FEATURE_ERROR_CODES) {
        const names = constantNames.get(code) ?? [];
        const sent = [`'${code}'`, ...names].join('|');
        if (new RegExp(`\\bcode:\\s*(?:${sent})(?!\\w)`).test(text)) {
          thrown.add(code);
        }
      }
    }
    const unthrown = FEATURE_ERROR_CODES.filter((code) => !thrown.has(code));
    expect(unthrown).toEqual([]);
  });

  it('given the feature code list > then no code is also an auth-flow code (#4558)', () => {
    const authFlow = new Set<string>(AUTH_FLOW_ERROR_CODES);
    expect(FEATURE_ERROR_CODES.filter((code) => authFlow.has(code))).toEqual(
      [],
    );
  });

  describe('#4369 stale product save', () => {
    const currentStock = {
      inventory_quantity: 9,
      variants: { 'TEE-L': 3 },
      updated_at: '2026-10-30T01:00:01.000Z',
    };

    it('given CATALOG_PRODUCT_CHANGED > then the admin gets the code, the message and the stock now', () => {
      const { status, body } = invoke(
        new ConflictException({
          code: 'CATALOG_PRODUCT_CHANGED',
          message: 'Changed.',
          current_stock: currentStock,
          product_id: 'must-not-leak',
        }),
        '/admin/catalog/products/abc',
      );

      expect(status).toBe(409);
      expect(body).toEqual({
        statusCode: 409,
        code: 'CATALOG_PRODUCT_CHANGED',
        message: 'Changed.',
        current_stock: currentStock,
        timestamp: expect.any(String),
        path: '/admin/catalog/products/abc',
      });
    });

    it('given extra keys on current_stock > then only the counts and updated_at pass', () => {
      const { body } = invoke(
        new ConflictException({
          code: 'CATALOG_PRODUCT_CHANGED',
          message: 'Changed.',
          current_stock: {
            ...currentStock,
            reserved_quantity: 2,
            updated_by: 'ops@gogocash.co',
          },
        }),
      );

      expect(body.current_stock).toEqual(currentStock);
    });

    it.each([
      [
        'an updated_at that is not an ISO instant',
        { ...currentStock, updated_at: 'yesterday' },
      ],
      [
        'an updated_at wrapped around the ISO instant',
        { ...currentStock, updated_at: 'x2026-10-30T01:00:01.000Zy' },
      ],
      ['a null updated_at', { ...currentStock, updated_at: null }],
      [
        'a stock count that is not a whole number',
        { ...currentStock, inventory_quantity: '9' },
      ],
      ['a negative stock count', { ...currentStock, inventory_quantity: -1 }],
      [
        'a size count that is not a whole number',
        { ...currentStock, variants: { 'TEE-L': 3.5 } },
      ],
      ['an empty SKU', { ...currentStock, variants: { '': 3 } }],
      [
        'a SKU longer than 120 characters',
        { ...currentStock, variants: { ['T'.repeat(121)]: 3 } },
      ],
      [
        'more than 50 sizes',
        {
          ...currentStock,
          variants: Object.fromEntries(
            Array.from({ length: 51 }, (_, index) => [`SKU-${index}`, 1]),
          ),
        },
      ],
    ])(
      'given %s > then keeps the code and drops current_stock',
      (_label, tampered) => {
        const { body } = invoke(
          new ConflictException({
            code: 'CATALOG_PRODUCT_CHANGED',
            message: 'Changed.',
            current_stock: tampered,
          }),
        );

        expect(body.code).toBe('CATALOG_PRODUCT_CHANGED');
        expect(body).not.toHaveProperty('current_stock');
      },
    );

    it('given 50 sizes, a 120-character SKU and a zero count > then current_stock passes (#4369 pins)', () => {
      const sku = 'T'.repeat(120);
      const variants = Object.fromEntries(
        Array.from({ length: 49 }, (_, index) => [`SKU-${index}`, 1]),
      );
      variants[sku] = 0;
      const stock = {
        inventory_quantity: 0,
        variants,
        updated_at: currentStock.updated_at,
      };
      const { body } = invoke(
        new ConflictException({
          code: 'CATALOG_PRODUCT_CHANGED',
          message: 'Changed.',
          current_stock: stock,
        }),
      );

      expect(body.current_stock).toEqual(stock);
    });

    it('given another allowlisted code carrying current_stock > then drops it', () => {
      const { body } = invoke(
        new ConflictException({
          code: 'POLICY_CATEGORY_REVISION_CONFLICT',
          message: 'Refused.',
          current_stock: currentStock,
        }),
      );

      expect(body.code).toBe('POLICY_CATEGORY_REVISION_CONFLICT');
      expect(body).not.toHaveProperty('current_stock');
    });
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

  // #5265: the campaign send's two kill-switch 503s are definite refusals
  // (nothing was sent). Pinned by name, so dropping either code from the
  // contract list fails here and the admin cannot fall back to "may have
  // started sending".
  it.each(['CAMPAIGN_SENDING_DISABLED', 'CAMPAIGN_INDEXES_NOT_READY'])(
    'given the campaign send 503 %s > then the admin gets the code and the words',
    (code) => {
      const { status, body } = invoke(
        new ServiceUnavailableException({
          statusCode: 503,
          code,
          message: 'Nothing was sent.',
        }),
        '/admin/notification-campaigns/abc/send',
      );
      expect(status).toBe(503);
      expect(body).toEqual({
        statusCode: 503,
        code,
        message: 'Nothing was sent.',
        timestamp: expect.any(String),
        path: '/admin/notification-campaigns/abc/send',
      });
    },
  );

  // #4179: Give a reward releases its request key only on this exact code,
  // so the filter must pass it through and drop everything else.
  it('given the compensation not-for-order 503 > then the admin gets the code and the words only', () => {
    const refusal = compensationNotForOrderOffRefusal();
    const { status, body } = invoke(
      new ServiceUnavailableException({
        ...(refusal.getResponse() as object),
        reference: 'CS-2041',
        user_id: 'must-not-leak',
      }),
      '/withdraw/create-reward',
    );
    expect(status).toBe(503);
    expect(body).toEqual({
      statusCode: 503,
      code: ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE,
      message: ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
      timestamp: expect.any(String),
      path: '/withdraw/create-reward',
    });
  });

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

/**
 * body-parser refuses a request before any controller runs and raises an
 * `http-errors` object: `expose: true` with a 4xx status. A 413 is an
 * over-limit body; a 415 is a compressed body (`encoding.unsupported`) or a
 * charset it does not take (`charset.unsupported`). Nest hands these to the
 * filter unchanged, so they must keep their status, carry no code, never echo
 * the raw message, and log at warn rather than error.
 */
describe('SanitisedExceptionFilter: body-parser refusals', () => {
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function httpErrorsShaped(
    status: number,
    message: string,
    props: Record<string, unknown> = {},
  ): Error {
    return Object.assign(new Error(message), {
      status,
      statusCode: status,
      expose: true,
      ...props,
    });
  }

  it('given a body over the JSON limit > then answers 413 with a fixed message, no code, and a warn log', () => {
    const { status, body } = invoke(
      httpErrorsShaped(413, 'request entity too large', {
        type: 'entity.too.large',
      }),
      '/admin/login',
    );

    expect(status).toBe(413);
    expect(body).toEqual({
      statusCode: 413,
      message: 'Request body is too large',
      timestamp: expect.any(String),
      path: '/admin/login',
    });
    expect(body.code).toBeUndefined();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      'POST /admin/login → 413 entity.too.large',
    );
  });

  it('given a Content-Encoding body-parser refuses > then answers 415 with the fixed encoding message', () => {
    const { status, body } = invoke(
      httpErrorsShaped(415, 'content encoding unsupported', {
        encoding: 'gzip',
        type: 'encoding.unsupported',
      }),
      '/admin/login',
    );

    expect(status).toBe(415);
    expect(body.message).toBe('Unsupported request body encoding');
    expect(body.code).toBeUndefined();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('given a charset body-parser does not take > then answers 415 and neither the response nor the log echoes the raw charset', () => {
    const { status, body } = invoke(
      httpErrorsShaped(415, 'unsupported charset "EVIL<script>"', {
        charset: 'EVIL<script>',
        type: 'charset.unsupported',
      }),
      '/admin/login',
    );

    expect(status).toBe(415);
    expect(body.message).toBe('Unsupported request body encoding');
    expect(JSON.stringify(body)).not.toContain('EVIL');
    expect(JSON.stringify(warnSpy.mock.calls)).not.toContain('EVIL');
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('given a 400 body-parser refusal > then answers 400 with the fixed bad request message', () => {
    const { status, body } = invoke(
      httpErrorsShaped(400, 'request aborted', { type: 'request.aborted' }),
      '/admin/login',
    );

    expect(status).toBe(400);
    expect(body.message).toBe('Bad request');
    expect(body.code).toBeUndefined();
  });

  it('given another 4xx refusal that exposes its message > then answers that status with the generic request message', () => {
    const { status, body } = invoke(
      httpErrorsShaped(422, 'raw detail the client must not read'),
      '/admin/login',
    );

    expect(status).toBe(422);
    expect(body.message).toBe('Request failed');
    expect(JSON.stringify(body)).not.toContain('raw detail');
  });

  it('given a 4xx status with no expose flag > then stays a sanitised 500 that logs at error', () => {
    const { status, body } = invoke(
      Object.assign(new Error('internal detail'), { status: 418 }),
      '/admin/login',
    );

    expect(status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('given a 503 that does not expose itself > then stays a sanitised 500 that logs at error', () => {
    const { status, body } = invoke(
      Object.assign(new Error('upstream down'), {
        status: 503,
        statusCode: 503,
        expose: false,
      }),
      '/admin/login',
    );

    expect(status).toBe(500);
    expect(body.message).toBe('Internal server error');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('preserves boolean canRequestAccess only on ADMIN_ACCESS_NOT_WHITELISTED', () => {
    const allowedTrue = invoke(
      new ForbiddenException({
        code: 'ADMIN_ACCESS_NOT_WHITELISTED',
        canRequestAccess: true,
        message: 'This Google account is not whitelisted for GoGoCash Admin.',
      }),
      '/admin/session/access/exchange',
    );
    expect(allowedTrue.status).toBe(403);
    expect(allowedTrue.body.code).toBe('ADMIN_ACCESS_NOT_WHITELISTED');
    expect(allowedTrue.body.canRequestAccess).toBe(true);

    const allowedFalse = invoke(
      new ForbiddenException({
        code: 'ADMIN_ACCESS_NOT_WHITELISTED',
        canRequestAccess: false,
        message: 'Multiple admin accounts match this Google email.',
      }),
      '/admin/session/access/exchange',
    );
    expect(allowedFalse.status).toBe(403);
    expect(allowedFalse.body.canRequestAccess).toBe(false);

    const otherCode = invoke(
      new BadRequestException({
        code: 'ADMIN_ACCESS_ALREADY_WHITELISTED',
        canRequestAccess: true,
        message: 'Already whitelisted.',
      }),
      '/admin/access-requests/submit',
    );
    expect(otherCode.status).toBe(400);
    expect(otherCode.body.canRequestAccess).toBeUndefined();
  });
});
