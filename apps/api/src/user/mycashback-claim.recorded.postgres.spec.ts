import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';

import { verifyFirebaseIdToken } from 'src/auth/firebase-admin.provider';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { EmailService } from 'src/email/email.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { MyCashbackClaimPort } from './mycashback-claim.port';
import { PostgresMyCashbackClaimAdapter } from './mycashback-claim.postgres.adapter';
import { MyCashbackClaimService } from './mycashback-claim.service';
import {
  assertAllRecordedStepsReplayed,
  hexOf,
  insertUserPgRow,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { UserReadPort } from './user-read.port';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const NOW = new Date('2099-01-01T00:00:00.000Z');
const MINUTE = 60_000;
const at = (offset: number) => new Date(NOW.getTime() + offset);
const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/user-mycashback-claim',
);

const oid = (hex: string) => new Types.ObjectId(hex);
const MEMBER = oid('6650000000000000000a0001');
const OTHER_MEMBER = oid('6650000000000000000a0002');
const RIVAL = oid('6650000000000000000a0003');
const MISSING_MEMBER = oid('6650000000000000000a0009');
const ACCOUNT_A = oid('6650000000000000000b0001');
const ACCOUNT_B = oid('6650000000000000000b0002');
const ACCOUNT_C = oid('6650000000000000000b0003');
const ACCOUNT_D = oid('6650000000000000000b0004');
const DECOY_ACCOUNT = oid('6650000000000000000b0009');
const MEMBER_CODE_ROW = oid('6650000000000000000c0001');
const OTHER_CODE_ROW = oid('6650000000000000000c0002');

const ADDRESS = 'claim-owner@example.test';
const MIXED_CASE_ADDRESS = 'Claim-Owner@Example.test';
const OTHER_ADDRESS = 'someone-else@example.test';
const PHONE_E164 = '+66800000001';
const PHONE_NATIONAL = '0800000001';
const OTHER_PHONE_NATIONAL = '0800000002';
const PHONE_TOKEN = 'synthetic-firebase-token-fixture';
const CODE = '123456';
const WRONG_CODE = '654321';

jest.mock('src/auth/firebase-admin.provider', () => ({
  verifyFirebaseIdToken: jest.fn(),
}));

jest.mock('bcrypt', () => {
  const actual = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  return {
    ...actual,
    hash: jest.fn(),
  };
});

const emailService = {
  sendOtp: jest.fn<Promise<void>, [unknown]>(),
};
const crypto = require('node:crypto') as {
  randomInt: (min: number, max: number) => number;
};

function errorShape(error: Error) {
  return {
    name: error.name,
    message: error.message,
    ...(error instanceof HttpException
      ? { status: error.getStatus(), response: error.getResponse() }
      : {}),
    ...('code' in error ? { code: error.code } : {}),
  };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    const result = await run();
    return { result: result === undefined ? { $undefined: true } : result };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: errorShape(error) };
  }
}

type FaultMode = {
  failAccountRead?: boolean;
  failOtpRead?: boolean;
  failOtpWrite?: boolean;
  failOtpDelete?: boolean;
  failUserWrite?: boolean;
  failHolderRead?: boolean;
  raceAccountC?: boolean;
};

describePg(
  '#6399 Part 12 member MyCashback claim recordings on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(60_000);
    let ctx: UserPgContext;
    let codeHash: string;
    const replayed = new Set<string>();
    const warningsSource = loggerWarningLog();

    beforeAll(async () => {
      ctx = await startUserPg('mcb_claim_pg');
      codeHash = bcrypt.hashSync(CODE, '$2b$04$' + '.'.repeat(22));
    });

    beforeEach(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      emailService.sendOtp.mockReset();
      jest.mocked(verifyFirebaseIdToken).mockReset();
      jest.spyOn(crypto, 'randomInt').mockReturnValue(Number(CODE));
      jest
        .mocked(bcrypt.hash)
        .mockClear()
        .mockImplementation((() => Promise.resolve(codeHash)) as never);
      await truncateUserPgTables(ctx, [
        'mycashback_claim_otps',
        'user_mycashback_links',
        'user_mycashbacks',
        'users',
      ]);
    });

    afterEach(() => {
      jest.restoreAllMocks();
      jest.useRealTimers();
    });

    afterAll(async () => {
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    async function serviceWith(
      fault: FaultMode = {},
    ): Promise<MyCashbackClaimService> {
      const base = new PostgresMyCashbackClaimAdapter(ctx.pool, ctx.schema);
      let raceArmed = Boolean(fault.raceAccountC);
      const port: MyCashbackClaimPort = {
        findAccountsByPhone: async (phones, limit) => {
          if (fault.failAccountRead) {
            throw new Error('synthetic account read failure');
          }
          return base.findAccountsByPhone(phones, limit);
        },
        findAccountsByEmail: async (email, limit) => {
          if (fault.failAccountRead) {
            throw new Error('synthetic account read failure');
          }
          return base.findAccountsByEmail(email, limit);
        },
        findLinkHolder: async (accountId) => {
          if (fault.failHolderRead) {
            throw new Error('synthetic holder read failure');
          }
          const holder = await base.findLinkHolder(accountId);
          if (raceArmed && accountId === ACCOUNT_C.toHexString()) {
            raceArmed = false;
            await insertUserPgRow(ctx, {
              id: RIVAL,
              idFirebase: 'firebase-uid-fixture-rival',
              mycashbackLinkedIds: [ACCOUNT_C],
            });
          }
          return holder;
        },
        linkToMember: async (mId, accountId) => {
          if (fault.failUserWrite) {
            throw new Error('synthetic user write failure');
          }
          return base.linkToMember(mId, accountId);
        },
        storeEmailCode: async (mId, target, code) => {
          if (fault.failOtpWrite) {
            throw new Error('synthetic otp write failure');
          }
          return base.storeEmailCode(mId, target, code);
        },
        giveUpEmailCode: async (mId, target, otpHash) => {
          if (fault.failOtpDelete) {
            throw new Error('synthetic code delete failure');
          }
          return base.giveUpEmailCode(mId, target, otpHash);
        },
        findEmailCode: async (mId, target) => {
          if (fault.failOtpRead) {
            throw new Error('synthetic otp read failure');
          }
          return base.findEmailCode(mId, target);
        },
        countWrongAttempt: async (code) => {
          if (fault.failOtpWrite) {
            throw new Error('synthetic otp write failure');
          }
          return base.countWrongAttempt(code);
        },
        spendCode: async (code, spend) => {
          if (fault.failOtpWrite) {
            throw new Error('synthetic otp write failure');
          }
          return base.spendCode(code, spend);
        },
      };

      const testing = await Test.createTestingModule({
        providers: [
          MyCashbackClaimService,
          { provide: MyCashbackClaimPort, useValue: port },
          {
            provide: UserReadPort,
            useValue: new PostgresUserReadAdapter(ctx.pool, ctx.schema),
          },
          { provide: EmailService, useValue: emailService },
        ],
      }).compile();
      return testing.get(MyCashbackClaimService);
    }

    function liftClosedGate() {
      jest
        .spyOn(
          MyCashbackClaimService.prototype as unknown as {
            assertNewLinkingClosed: () => void;
          },
          'assertNewLinkingClosed',
        )
        .mockImplementation(() => undefined);
    }

    const seedMember = (id = MEMBER, linked: Types.ObjectId[] = []) =>
      insertUserPgRow(ctx, {
        id,
        username: `member-${id.toHexString().slice(-4)}`,
        idFirebase: `firebase-uid-fixture-${id.toHexString().slice(-4)}`,
        mycashbackLinkedIds: linked,
      });

    const seedAccounts = async (
      rows: { _id: Types.ObjectId; email?: string; phoneNumber?: string }[],
    ) => {
      const tbl = pgTable('user_mycashbacks', ctx.schema);
      for (const row of rows) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${tbl} (id, buyer_id, email, phone_number, balance_stored, banned_stored)
                VALUES (${hexOf(row._id)}, ${`buyer-fixture-${row._id.toHexString().slice(-4)}`}, ${row.email ?? null}, ${row.phoneNumber ?? null}, false, false)`,
        );
      }
    };

    const seedCode = async (
      fields: {
        _id?: Types.ObjectId;
        userId?: Types.ObjectId;
        otpHash?: string;
        expiresAt?: Date;
        attempts?: number;
        verified?: boolean;
      } = {},
    ) => {
      const tbl = pgTable('mycashback_claim_otps', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
                id, user_id, channel, target, otp_hash, expires_at,
                attempts, verified, linked_mycashback_ids, conflicted_mycashback_ids,
                verified_at, created_at, updated_at
              ) VALUES (
                ${hexOf(fields._id ?? MEMBER_CODE_ROW)},
                ${hexOf(fields.userId ?? MEMBER)},
                'email',
                ${ADDRESS},
                ${fields.otpHash ?? codeHash},
                ${fields.expiresAt ?? at(5 * MINUTE)},
                ${fields.attempts ?? 0},
                ${fields.verified ?? false},
                ${[]}::text[],
                ${[]}::text[],
                ${null},
                ${at(-5 * MINUTE)},
                ${at(-5 * MINUTE)}
              )`,
      );
    };

    const manyAccounts = (
      count: number,
      contact: { email?: string; phoneNumber?: string },
    ) =>
      Array.from({ length: count }, (_, index) => ({
        _id: oid(`6650000000000000000d${String(index + 1).padStart(4, '0')}`),
        ...contact,
      }));

    type Step = {
      name: string;
      method: 'requestEmailClaim' | 'verifyEmailClaim' | 'claimByPhoneToken';
      gate: 'closed' | 'lifted';
      args: readonly string[];
      seed?: () => Promise<unknown>;
      fault?: FaultMode;
      before?: () => void;
      /**
       * MongoDB refuses `$ne` in a partial index, so `uniq_live_mycashback_claim_contact`
       * was not built on MongoDB during recording; PostgreSQL (0045) builds and
       * enforces it (`23505`).
       */
      pgEnforcesLiveContactIndex?: boolean;
    };

    function step(definition: Step) {
      it(definition.name, async () => {
        replayed.add(`${definition.name}.json`);
        if (definition.seed) await definition.seed();
        await warningsSource.begin();
        const service = await serviceWith(definition.fault);
        if (definition.gate === 'lifted') liftClosedGate();
        definition.before?.();
        const fn = service[definition.method] as (
          ...args: string[]
        ) => Promise<unknown>;
        const out = JSON.parse(
          JSON.stringify(
            await outcome(() => fn.apply(service, [...definition.args])),
          ),
        ) as { error?: { status?: number; code?: string; message?: string } };
        const warnings = await warningsSource.end();

        const recorded = readRecordedJson<{
          call: unknown;
          output: { error?: { status?: number } };
          effects: { warnings?: unknown[] };
        }>(RECORDED_DIR, definition.name);

        expect({
          service: 'MyCashbackClaimService',
          method: definition.method,
          gate: definition.gate,
        }).toStrictEqual(recorded.call);

        if (definition.pgEnforcesLiveContactIndex) {
          expect(out.error?.code).toBe('23505');
          expect(out.error?.message).toContain(
            'uniq_live_mycashback_claim_contact',
          );
        } else if (
          recorded.output.error &&
          recorded.output.error.status === undefined
        ) {
          expect(out.error).toBeDefined();
          expect(out.error?.status).toBeUndefined();
        } else {
          expect(out).toStrictEqual(recorded.output);
        }
        if (recorded.effects.warnings !== undefined) {
          expect(warnings).toStrictEqual(recorded.effects.warnings);
        }
      });
    }

    const memberId = MEMBER.toHexString();

    step({
      name: '01-closed-email-request',
      method: 'requestEmailClaim',
      gate: 'closed',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      },
    });
    step({
      name: '02-closed-email-verify',
      method: 'verifyEmailClaim',
      gate: 'closed',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode();
      },
    });
    step({
      name: '03-closed-phone-claim',
      method: 'claimByPhoneToken',
      gate: 'closed',
      args: [memberId, PHONE_TOKEN],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, phoneNumber: PHONE_NATIONAL }]);
      },
    });
    step({
      name: '10-request-member-id-not-an-object-id',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: ['not-an-object-id', ADDRESS],
    });
    step({
      name: '11-request-member-missing',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [MISSING_MEMBER.toHexString(), ADDRESS],
      seed: () => seedMember(),
    });
    step({
      name: '12-request-address-not-valid',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, 'not-an-address'],
      seed: () => seedMember(),
    });
    step({
      name: '13-request-no-account-and-mixed-case-stored-address-not-found',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ` ${MIXED_CASE_ADDRESS} `],
      seed: async () => {
        await seedMember();
        await seedAccounts([
          { _id: DECOY_ACCOUNT, email: MIXED_CASE_ADDRESS },
          { _id: ACCOUNT_B, email: OTHER_ADDRESS },
        ]);
      },
    });
    step({
      name: '14-request-sends-a-new-code',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, MIXED_CASE_ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([
          { _id: ACCOUNT_A, email: ADDRESS },
          { _id: ACCOUNT_B, email: OTHER_ADDRESS },
        ]);
      },
    });
    step({
      name: '15-request-replaces-the-members-earlier-code',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode({
          otpHash: 'earlier-code-fixture',
          attempts: 3,
          expiresAt: at(-MINUTE),
        });
      },
    });
    step({
      name: '16-request-while-another-members-code-is-live',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      pgEnforcesLiveContactIndex: true,
      seed: async () => {
        await seedMember();
        await seedMember(OTHER_MEMBER);
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode({ _id: OTHER_CODE_ROW, userId: OTHER_MEMBER });
      },
    });
    step({
      name: '17-request-send-certainly-failed-gives-the-code-up',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      },
      before: () =>
        emailService.sendOtp.mockRejectedValue(
          new EmailDeliveryError('rejected'),
        ),
    });
    step({
      name: '18-request-send-may-have-arrived-keeps-the-code',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      },
      before: () =>
        emailService.sendOtp.mockRejectedValue(
          new EmailDeliveryError('network'),
        ),
    });
    step({
      name: '19-request-too-many-accounts-for-one-address',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts(manyAccounts(21, { email: ADDRESS }));
      },
    });
    step({
      name: '20-request-account-read-fails',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: () => seedMember(),
      fault: { failAccountRead: true },
    });
    step({
      name: '21-request-code-write-fails',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      },
      fault: { failOtpWrite: true },
    });
    step({
      name: '21x-request-send-certainly-failed-and-the-code-delete-fails',
      method: 'requestEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
      },
      fault: { failOtpDelete: true },
      before: () =>
        emailService.sendOtp.mockRejectedValue(
          new EmailDeliveryError('rejected'),
        ),
    });
    step({
      name: '30-verify-no-code',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ _id: OTHER_CODE_ROW, userId: OTHER_MEMBER });
      },
    });
    step({
      name: '31-verify-code-expired',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ expiresAt: at(-1) });
      },
    });
    step({
      name: '32-verify-code-already-verified',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ verified: true });
      },
    });
    step({
      name: '33-verify-code-already-consumed',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ otpHash: 'consumed' });
      },
    });
    step({
      name: '34-verify-at-the-attempt-limit',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ attempts: 5 });
      },
    });
    step({
      name: '35-verify-wrong-code-counts-an-attempt',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, WRONG_CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ attempts: 2 });
      },
    });
    step({
      name: '35x-verify-wrong-code-counter-write-fails',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, WRONG_CODE],
      seed: async () => {
        await seedMember();
        await seedCode({ attempts: 2 });
      },
      fault: { failOtpWrite: true },
    });
    step({
      name: '36-verify-links-new-keeps-held-and-refuses-taken-accounts',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ` ${MIXED_CASE_ADDRESS} `, ` ${CODE} `],
      seed: async () => {
        await seedMember(MEMBER, [ACCOUNT_B]);
        await seedMember(OTHER_MEMBER, [ACCOUNT_C]);
        await seedAccounts([
          { _id: ACCOUNT_A, email: ADDRESS },
          { _id: ACCOUNT_B, email: ADDRESS },
          { _id: ACCOUNT_C, email: ADDRESS },
          { _id: DECOY_ACCOUNT, email: MIXED_CASE_ADDRESS },
          { _id: ACCOUNT_D, email: OTHER_ADDRESS },
        ]);
        await seedCode({ attempts: 4, expiresAt: NOW });
      },
    });
    step({
      name: '37-verify-lost-race-on-the-link-index-refuses-that-account',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([
          { _id: ACCOUNT_A, email: ADDRESS },
          { _id: ACCOUNT_C, email: ADDRESS },
        ]);
        await seedCode();
      },
      fault: { raceAccountC: true },
    });
    step({
      name: '37x-verify-lost-race-does-not-stop-the-account-after-it',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([
          { _id: ACCOUNT_C, email: ADDRESS },
          { _id: ACCOUNT_A, email: ADDRESS },
        ]);
        await seedCode();
      },
      fault: { raceAccountC: true },
    });
    step({
      name: '38-verify-link-write-fails-and-the-code-stays-unspent',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode();
      },
      fault: { failUserWrite: true },
    });
    step({
      name: '39-verify-no-account-left-consumes-the-code',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedCode();
      },
    });
    step({
      name: '39x-verify-consume-write-fails-and-the-code-stays-unspent',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode();
      },
      fault: { failOtpWrite: true },
    });
    step({
      name: '39y-verify-holder-read-fails',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode();
      },
      fault: { failHolderRead: true },
    });
    step({
      name: '39z-verify-code-read-fails',
      method: 'verifyEmailClaim',
      gate: 'lifted',
      args: [memberId, ADDRESS, CODE],
      seed: async () => {
        await seedMember();
        await seedAccounts([{ _id: ACCOUNT_A, email: ADDRESS }]);
        await seedCode();
      },
      fault: { failOtpRead: true },
    });

    const phoneToken = (claims: Record<string, unknown>) => () =>
      jest.mocked(verifyFirebaseIdToken).mockResolvedValue(claims as never);

    step({
      name: '50-phone-token-blank',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, '   '],
      seed: () => seedMember(),
    });
    step({
      name: '51-phone-token-rejected',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, PHONE_TOKEN],
      seed: () => seedMember(),
      before: () =>
        jest
          .mocked(verifyFirebaseIdToken)
          .mockRejectedValue(new Error('synthetic token expired')),
    });
    step({
      name: '52-phone-token-from-another-provider',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, PHONE_TOKEN],
      seed: () => seedMember(),
      before: phoneToken({
        firebase: { sign_in_provider: 'password' },
        phone_number: PHONE_E164,
      }),
    });
    step({
      name: '53-phone-links-both-stored-forms-and-refuses-a-taken-account',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, ` ${PHONE_TOKEN} `],
      seed: async () => {
        await seedMember();
        await seedMember(OTHER_MEMBER, [ACCOUNT_C]);
        await seedAccounts([
          { _id: ACCOUNT_B, phoneNumber: PHONE_E164 },
          { _id: ACCOUNT_A, phoneNumber: PHONE_NATIONAL },
          { _id: ACCOUNT_C, phoneNumber: PHONE_NATIONAL },
          { _id: DECOY_ACCOUNT, phoneNumber: OTHER_PHONE_NATIONAL },
        ]);
      },
      before: phoneToken({
        firebase: { sign_in_provider: 'phone' },
        phone_number: PHONE_E164,
      }),
    });
    step({
      name: '54-phone-no-account',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, PHONE_TOKEN],
      seed: async () => {
        await seedMember();
        await seedAccounts([
          { _id: DECOY_ACCOUNT, phoneNumber: OTHER_PHONE_NATIONAL },
        ]);
      },
      before: phoneToken({
        firebase: { sign_in_provider: 'phone' },
        phone_number: PHONE_E164,
      }),
    });
    step({
      name: '55-phone-too-many-accounts-for-one-number',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, PHONE_TOKEN],
      seed: async () => {
        await seedMember();
        await seedAccounts(manyAccounts(21, { phoneNumber: PHONE_NATIONAL }));
      },
      before: phoneToken({
        firebase: { sign_in_provider: 'phone' },
        phone_number: PHONE_E164,
      }),
    });
    step({
      name: '56-phone-account-read-fails',
      method: 'claimByPhoneToken',
      gate: 'lifted',
      args: [memberId, PHONE_TOKEN],
      seed: () => seedMember(),
      fault: { failAccountRead: true },
      before: phoneToken({
        firebase: { sign_in_provider: 'phone' },
        phone_number: PHONE_E164,
      }),
    });
  },
);
