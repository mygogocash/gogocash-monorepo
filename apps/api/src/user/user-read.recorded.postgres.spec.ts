import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAppChromeAdapter } from 'src/app-chrome/app-chrome.mongo.adapter';
import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { WelcomeEmailService } from 'src/notification/welcome-email.service';
import { ProductAccessGate } from 'src/product-access/product-access-gate';
import { MongoProductAccessAdapter } from 'src/product-access/product-access.mongo.adapter';
import { ProductAccessService } from 'src/product-access/product-access.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import { queryReturning } from 'src/test-support/query-returning';

import { PostgresMyCashbackClaimAdapter } from './mycashback-claim.postgres.adapter';
import { MyCashbackClaimService } from './mycashback-claim.service';
import {
  assertAllRecordedStepsReplayed,
  insertUserPgRow,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const RECORDED_DIR = path.join(__dirname, '../test-support/recorded/user-read');

const TH_MEMBER = '639900000000000000000001';
const VN_MEMBER = '639900000000000000000002';
const NO_MARKET_MEMBER = '639900000000000000000003';
const NULL_MARKET_MEMBER = '639900000000000000000004';
const ODD_MARKET_MEMBER = '639900000000000000000005';
const BLANK_MARKET_MEMBER = '639900000000000000000006';
const CLAIM_MEMBER = '63990000000000000000000a';
const MISSING_MEMBER = '639900000000000000000099';

function objectIdSecondsBefore(seconds: number): Types.ObjectId {
  return Types.ObjectId.createFromTime(
    Math.floor(RECORDED_NOW.getTime() / 1000) - seconds,
  );
}

const FRESH_VERIFIED = objectIdSecondsBefore(60);
const FRESH_UNVERIFIED = objectIdSecondsBefore(120);
const FRESH_MISSING = objectIdSecondsBefore(180);
const OLD_VERIFIED = objectIdSecondsBefore(400 * 24 * 60 * 60);

function thrown(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

describePg(
  'User reader outputs and reads on PostgreSQL 19, recorded (#6399 Part 0 / #6424)',
  () => {
    jest.setTimeout(60_000);
    let ctx: UserPgContext;
    let savedSwitch: string | undefined;
    const replayed = new Set<string>();

    beforeAll(async () => {
      savedSwitch = process.env.WELCOME_EMAIL_ENABLED;
      process.env.WELCOME_EMAIL_ENABLED = '1';
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
      ctx = await startUserPg('user_read_pg');
    });

    afterAll(async () => {
      if (savedSwitch === undefined) delete process.env.WELCOME_EMAIL_ENABLED;
      else process.env.WELCOME_EMAIL_ENABLED = savedSwitch;
      jest.useRealTimers();
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    beforeEach(async () => {
      await truncateUserPgTables(ctx, ['users']);
      const seed = async (
        id: string | Types.ObjectId,
        opts: { market?: string | null; emailVerified?: boolean },
      ) => {
        const hex = id instanceof Types.ObjectId ? id.toHexString() : id;
        await insertUserPgRow(ctx, {
          id: hex,
          email: `${hex}@example.com`,
          username: `user-${hex}`,
          market: opts.market,
          emailVerified: opts.emailVerified ?? false,
        });
      };
      await seed(TH_MEMBER, { market: 'TH', emailVerified: true });
      await seed(VN_MEMBER, { market: 'VN', emailVerified: true });
      await seed(NO_MARKET_MEMBER, { emailVerified: false });
      await seed(NULL_MARKET_MEMBER, { market: null, emailVerified: false });
      await seed(ODD_MARKET_MEMBER, {
        market: 'Thailand',
        emailVerified: false,
      });
      await seed(BLANK_MARKET_MEMBER, { market: '', emailVerified: false });
      await seed(CLAIM_MEMBER, { market: 'TH', emailVerified: true });
      await seed(FRESH_VERIFIED, { market: 'TH', emailVerified: true });
      await seed(FRESH_UNVERIFIED, { market: 'VN', emailVerified: false });
      await seed(OLD_VERIFIED, { market: 'TH', emailVerified: true });
    });

    async function replay(name: string, body: () => Promise<unknown>) {
      replayed.add(`${name}.json`);
      let output: unknown;
      try {
        output = { ok: true, value: await body() };
      } catch (error) {
        output = thrown(error);
      }
      const recorded = readRecordedJson<{ output: unknown }>(
        RECORDED_DIR,
        name,
      );
      expect(output).toStrictEqual(recorded.output);
    }

    function gate(mode: 'everyone' | 'off' = 'everyone') {
      const accessModel = {
        findOne: ({ product }: { product: string }) =>
          queryReturning(
            mode === 'off' && product === 'spend'
              ? { product, mode: 'off' }
              : { product, mode: 'everyone' },
          ),
      };
      const grantModel = { find: () => queryReturning([]) };
      const switches = queryReturning([
        { market: 'TH', slot: 'feature.spend', destination: 'live' },
        { market: 'TH', slot: 'feature.compare', destination: 'live' },
        { market: 'VN', slot: 'feature.spend', destination: 'live' },
        { market: 'VN', slot: 'feature.compare', destination: 'live' },
      ]);
      (switches as { maxTimeMS: (ms: number) => unknown }).maxTimeMS = () =>
        switches;
      const entryModel = { find: () => switches };
      const access = new ProductAccessService(
        new MongoProductAccessAdapter(
          accessModel as never,
          grantModel as never,
          {} as never,
        ),
      );
      const chrome = new AppChromeService(
        new MongoAppChromeAdapter(entryModel as never),
        {} as never,
        {} as never,
      );
      return new ProductAccessGate(
        access,
        chrome,
        new PostgresUserReadAdapter(ctx.pool, ctx.schema),
      );
    }

    function claims() {
      return new MyCashbackClaimService(
        new PostgresMyCashbackClaimAdapter(ctx.pool, ctx.schema),
        new PostgresUserReadAdapter(ctx.pool, ctx.schema),
        { sendOtp: async () => undefined } as never,
      );
    }

    function openClaims() {
      const service = claims();
      jest
        .spyOn(
          service as unknown as { assertNewLinkingClosed: () => void },
          'assertNewLinkingClosed',
        )
        .mockImplementation(() => undefined);
      return service;
    }

    function welcome() {
      const sent: unknown[] = [];
      const service = new WelcomeEmailService(
        new PostgresUserReadAdapter(ctx.pool, ctx.schema),
        {
          dispatch: async (input: unknown) => {
            sent.push(input);
            return { status: 'sent' };
          },
        } as never,
      );
      return { service, sent };
    }

    it('01-gate-admits-thailand', () =>
      replay('01-gate-admits-thailand', () =>
        gate().admit('spend', TH_MEMBER),
      ));

    it('02-gate-admits-vietnam', () =>
      replay('02-gate-admits-vietnam', () => gate().admit('spend', VN_MEMBER)));

    it('03-gate-missing-market-is-thailand', () =>
      replay('03-gate-missing-market-is-thailand', () =>
        gate().admit('spend', NO_MARKET_MEMBER),
      ));

    it('04-gate-null-market-is-thailand', () =>
      replay('04-gate-null-market-is-thailand', () =>
        gate().admit('spend', NULL_MARKET_MEMBER),
      ));

    it('05-gate-missing-member', () =>
      replay('05-gate-missing-member', () =>
        gate().admit('spend', MISSING_MEMBER),
      ));

    it('06-gate-odd-market-refused', () =>
      replay('06-gate-odd-market-refused', () =>
        gate().admit('spend', ODD_MARKET_MEMBER),
      ));

    it('07-gate-blank-market-refused', () =>
      replay('07-gate-blank-market-refused', () =>
        gate().admit('spend', BLANK_MARKET_MEMBER),
      ));

    it('08-gate-product-off-reads-nothing', () =>
      replay('08-gate-product-off-reads-nothing', () =>
        gate('off').allows('spend', TH_MEMBER),
      ));

    it('09-gate-visitor-reads-no-member', () =>
      replay('09-gate-visitor-reads-no-member', () =>
        gate().admit('compare', null, {
          allowGuestWhenEveryone: true,
          guestCountry: 'vn',
        }),
      ));

    it('10-welcome-fresh-verified', () =>
      replay('10-welcome-fresh-verified', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          FRESH_VERIFIED.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('11-welcome-fresh-unverified', () =>
      replay('11-welcome-fresh-unverified', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          FRESH_UNVERIFIED.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('12-welcome-fresh-missing', () =>
      replay('12-welcome-fresh-missing', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          FRESH_MISSING.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('13-welcome-old-account-reads-nothing', () =>
      replay('13-welcome-old-account-reads-nothing', async () => {
        const box = welcome();
        await box.service.sendToFreshMember(
          OLD_VERIFIED.toHexString(),
          RECORDED_NOW,
        );
        return box.sent;
      }));

    it('14-welcome-switch-off-reads-nothing', () =>
      replay('14-welcome-switch-off-reads-nothing', async () => {
        delete process.env.WELCOME_EMAIL_ENABLED;
        try {
          const box = welcome();
          await box.service.sendToFreshMember(
            FRESH_VERIFIED.toHexString(),
            RECORDED_NOW,
          );
          return box.sent;
        } finally {
          process.env.WELCOME_EMAIL_ENABLED = '1';
        }
      }));

    it('15-claim-closed-reads-nothing', () =>
      replay('15-claim-closed-reads-nothing', () =>
        claims().requestEmailClaim(CLAIM_MEMBER, 'member@example.com'),
      ));

    it('16-claim-member-exists', () =>
      replay('16-claim-member-exists', () =>
        openClaims().requestEmailClaim(CLAIM_MEMBER, 'member@example.com'),
      ));

    it('17-claim-member-missing', () =>
      replay('17-claim-member-missing', () =>
        openClaims().requestEmailClaim(MISSING_MEMBER, 'member@example.com'),
      ));

    it('18-claim-invalid-id', () =>
      replay('18-claim-invalid-id', () =>
        openClaims().requestEmailClaim(
          'not-an-object-id',
          'member@example.com',
        ),
      ));
  },
);
