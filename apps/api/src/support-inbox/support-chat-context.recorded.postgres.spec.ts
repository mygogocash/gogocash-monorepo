import path from 'node:path';

import { HttpException } from '@nestjs/common';

import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';
import { SupportChatContextService } from './support-chat-context.service';
import {
  assertAllStepsReplayed,
  createSupportRecordedPgGate,
  readRecordedJson,
  seedMissionOrderRow,
  seedWithdrawRow,
  startSupportRecordedPgEnv,
  type SupportRecordedPgEnv,
} from './testing/support-inbox-recorded-pg';

const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b0000000000000000000a1';
const OTHER_MEMBER = '64b0000000000000000000a2';
const ORDER_OWN = '64b0000000000000000000d1';
const ORDER_OWN_NO_PURCHASE = '64b0000000000000000000d2';
const ORDER_OWN_PADDED = '64b0000000000000000000d3';
const ORDER_OTHERS = '64b0000000000000000000d4';
const ORDER_ABSENT = '64b0000000000000000000d9';
const WITHDRAW_OWN = '64b0000000000000000000e1';
const WITHDRAW_OTHERS = '64b0000000000000000000e2';
const WITHDRAW_ABSENT = '64b0000000000000000000e9';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/support-chat-context',
);

const { describePostgres } = createSupportRecordedPgGate(
  'support-chat-context',
);

function settleOutput(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message,
  };
}

describePostgres('SupportChatContextService (recorded postgres)', () => {
  let env: SupportRecordedPgEnv;
  let service: SupportChatContextService;
  let failing: SupportChatContextService;
  const replayed = new Set<string>();

  beforeAll(async () => {
    jest.useFakeTimers({
      now: FROZEN,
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
    env = await startSupportRecordedPgEnv('support_chat_context_rec');
    await env.reset();

    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".mission_orders AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS user_id,
        ''::text COLLATE "C" AS user_id_kind,
        ''::text COLLATE "C" AS status,
        ''::text COLLATE "C" AS currency,
        NULL::timestamptz AS purchase_date,
        ''::text COLLATE "C" AS purchase_date_kind,
        NULL::jsonb AS purchase_date_raw,
        NULL::timestamptz AS created_at,
        ''::text COLLATE "C" AS created_at_kind,
        NULL::jsonb AS created_at_raw,
        NULL::jsonb AS offer_snapshot,
        NULL::jsonb AS extra
      WHERE (1 / 0) = 0
    `);
    await env.pool.query(`
      CREATE OR REPLACE VIEW "${env.brokenSchema}".withdraws AS
      SELECT
        ''::text COLLATE "C" AS id,
        ''::text COLLATE "C" AS user_id,
        ''::text COLLATE "C" AS user_id_kind,
        ''::text COLLATE "C" AS status,
        ''::text AS currency,
        NULL::timestamptz AS created_at,
        ''::text COLLATE "C" AS created_at_kind,
        NULL::jsonb AS created_at_raw,
        '{}'::text[] COLLATE "C" AS stored_null_keys,
        '{}'::text[] COLLATE "C" AS stored_absent_keys,
        NULL::jsonb AS extra
      WHERE (1 / 0) = 0
    `);

    const created = new Date('2026-11-10T08:30:00.000Z');
    const purchased = new Date('2026-11-09T12:00:00.000Z');

    await seedMissionOrderRow(env.pool, {
      _id: ORDER_OWN,
      user_id: MEMBER,
      offer_snapshot: { name: 'Lazada' },
      status: 'pending',
      currency: 'THB',
      purchase_date: purchased,
      createdAt: created,
    });
    await seedMissionOrderRow(env.pool, {
      _id: ORDER_OWN_NO_PURCHASE,
      user_id: MEMBER,
      offer_snapshot: { name: 'Shopee' },
      status: 'approved',
      currency: 'THB',
      createdAt: created,
    });
    await seedMissionOrderRow(env.pool, {
      _id: ORDER_OWN_PADDED,
      user_id: MEMBER,
      offer_snapshot: { name: '  Padded Shop  ' },
      status: '  rejected  ',
      currency: '   ',
      purchase_date: purchased,
      createdAt: created,
    });
    await seedMissionOrderRow(env.pool, {
      _id: ORDER_OTHERS,
      user_id: OTHER_MEMBER,
      offer_snapshot: { name: 'Other Member Shop' },
      status: 'pending',
      currency: 'THB',
      purchase_date: purchased,
      createdAt: created,
    });

    await seedWithdrawRow(env.pool, {
      _id: WITHDRAW_OWN,
      user_id: MEMBER,
      status: 'pending',
      currency: 'USDC',
      createdAt: created,
    });
    await seedWithdrawRow(env.pool, {
      _id: WITHDRAW_OTHERS,
      user_id: OTHER_MEMBER,
      status: 'approved',
      currency: 'USDC',
      createdAt: created,
    });

    service = new SupportChatContextService(
      new PostgresSupportInboxMemberRecordsAdapter(env.pool, env.schema),
    );
    failing = new SupportChatContextService(
      new PostgresSupportInboxMemberRecordsAdapter(env.pool, env.brokenSchema),
    );
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      assertAllStepsReplayed(RECORDINGS_DIR, replayed);
    } finally {
      await env?.close();
    }
  });

  async function replay(
    name: string,
    call: Record<string, unknown>,
    run: () => Promise<unknown>,
  ) {
    replayed.add(`${name}.json`);
    const recorded = readRecordedJson<{
      call: Record<string, unknown>;
      output: Record<string, unknown>;
    }>(RECORDINGS_DIR, name);
    expect(call).toStrictEqual(recorded.call);

    let liveOutput: Record<string, unknown>;
    try {
      liveOutput = { ok: true, value: await run() };
    } catch (error) {
      liveOutput = settleOutput(error);
    }

    if (recorded.output.name === 'MongoServerError') {
      expect(liveOutput.ok).toBe(false);
      expect(typeof liveOutput.message).toBe('string');
      return;
    }
    expect(JSON.parse(JSON.stringify(liveOutput))).toStrictEqual(
      recorded.output,
    );
  }

  const resolve = (
    target: SupportChatContextService,
    userId: string,
    type: string,
    refId: string,
  ) => target.resolve(userId, { type: type as never, ref_id: refId });

  it('01-missing-order-found', async () => {
    const call = { userId: MEMBER, type: 'missing_order', ref_id: ORDER_OWN };
    await replay('01-missing-order-found', call, () =>
      resolve(service, MEMBER, 'missing_order', ORDER_OWN),
    );
  });

  it('02-missing-order-without-purchase-date-uses-created-at', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_OWN_NO_PURCHASE,
    };
    await replay(
      '02-missing-order-without-purchase-date-uses-created-at',
      call,
      () => resolve(service, MEMBER, 'missing_order', ORDER_OWN_NO_PURCHASE),
    );
  });

  it('03-missing-order-padded-text-is-trimmed-and-blank-is-null', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_OWN_PADDED,
    };
    await replay(
      '03-missing-order-padded-text-is-trimmed-and-blank-is-null',
      call,
      () => resolve(service, MEMBER, 'missing_order', ORDER_OWN_PADDED),
    );
  });

  it('04-missing-order-of-another-member', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_OTHERS,
    };
    await replay('04-missing-order-of-another-member', call, () =>
      resolve(service, MEMBER, 'missing_order', ORDER_OTHERS),
    );
  });

  it('05-missing-order-absent', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_ABSENT,
    };
    await replay('05-missing-order-absent', call, () =>
      resolve(service, MEMBER, 'missing_order', ORDER_ABSENT),
    );
  });

  it('06-withdrawal-found', async () => {
    const call = { userId: MEMBER, type: 'withdrawal', ref_id: WITHDRAW_OWN };
    await replay('06-withdrawal-found', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_OWN),
    );
  });

  it('07-withdrawal-of-another-member', async () => {
    const call = {
      userId: MEMBER,
      type: 'withdrawal',
      ref_id: WITHDRAW_OTHERS,
    };
    await replay('07-withdrawal-of-another-member', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_OTHERS),
    );
  });

  it('08-withdrawal-absent', async () => {
    const call = {
      userId: MEMBER,
      type: 'withdrawal',
      ref_id: WITHDRAW_ABSENT,
    };
    await replay('08-withdrawal-absent', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_ABSENT),
    );
  });

  it('09-member-id-is-not-24-hex', async () => {
    const call = {
      userId: `${MEMBER}0`,
      type: 'missing_order',
      ref_id: ORDER_OWN,
    };
    await replay('09-member-id-is-not-24-hex', call, () =>
      resolve(service, `${MEMBER}0`, 'missing_order', ORDER_OWN),
    );
  });

  it('10-reference-id-is-not-24-hex', async () => {
    const call = {
      userId: MEMBER,
      type: 'withdrawal',
      ref_id: WITHDRAW_OWN.slice(1),
    };
    await replay('10-reference-id-is-not-24-hex', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_OWN.slice(1)),
    );
  });

  it('11-capital-hex-ids-are-accepted', async () => {
    const call = {
      userId: MEMBER.toUpperCase(),
      type: 'missing_order',
      ref_id: ORDER_OWN.toUpperCase(),
    };
    await replay('11-capital-hex-ids-are-accepted', call, () =>
      resolve(
        service,
        MEMBER.toUpperCase(),
        'missing_order',
        ORDER_OWN.toUpperCase(),
      ),
    );
  });

  it('12-unknown-context-type', async () => {
    const call = { userId: MEMBER, type: 'conversion', ref_id: ORDER_OWN };
    await replay('12-unknown-context-type', call, () =>
      resolve(service, MEMBER, 'conversion', ORDER_OWN),
    );
  });

  it('13-missing-order-store-down', async () => {
    const call = { userId: MEMBER, type: 'missing_order', ref_id: ORDER_OWN };
    await replay('13-missing-order-store-down', call, () =>
      resolve(failing, MEMBER, 'missing_order', ORDER_OWN),
    );
  });

  it('14-withdrawal-store-down', async () => {
    const call = { userId: MEMBER, type: 'withdrawal', ref_id: WITHDRAW_OWN };
    await replay('14-withdrawal-store-down', call, () =>
      resolve(failing, MEMBER, 'withdrawal', WITHDRAW_OWN),
    );
  });
});
