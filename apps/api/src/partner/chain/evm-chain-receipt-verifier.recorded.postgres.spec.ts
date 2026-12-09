import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Interface, type TransactionReceipt } from 'ethers';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresPartnerAdapter } from '../partner.postgres.adapter';
import type { CeloActionVerifierInput } from './celo-action-verifier';
import {
  EvmChainReceiptVerifier,
  type CeloRpcProvider,
} from './evm-chain-receipt-verifier';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[evm-chain-receipt-verifier recorded pg spec] skipped: ${skipReason}`,
  );
}

const RECORDED_NOW = new Date('2026-12-02T05:00:00.000Z');
const RECORDINGS = path.join(
  __dirname,
  '../../test-support/recorded/partner-chain',
);

const CELO = 42_220;
const ALFAJORES = 44_787;
const TOKEN = '0xfeed000000000000000000000000000000000001';
const OTHER_TOKEN = '0xfeed000000000000000000000000000000000002';
const MEMBER_WALLET = '0xfeed000000000000000000000000000000000042';
const OTHER_WALLET = '0xfeed000000000000000000000000000000000043';
const HOT_WALLET = '0xfeed000000000000000000000000000000000099';
const TX = '0xabc0000000000000000000000000000000000000000000000000000000009b01';
const TX_UPPER = TX.toUpperCase().replace('0X', '0x');
const HEAD_BLOCK = 110;
const RECEIPT_BLOCK = 100;

const ERC20 = new Interface([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
]);

type LogSpec = {
  index: number;
  token?: string;
  from?: string;
  to?: string;
  value?: bigint;
  approval?: boolean;
};

type ChainSpec = {
  logs?: LogSpec[];
  status?: number;
  blockNumber?: number | null;
  head?: number;
  missing?: boolean;
  down?: string;
};

function transferLog(spec: LogSpec) {
  const encoded = spec.approval
    ? ERC20.encodeEventLog('Approval', [
        spec.from ?? HOT_WALLET,
        spec.to ?? MEMBER_WALLET,
        spec.value ?? 1_000_000n,
      ])
    : ERC20.encodeEventLog('Transfer', [
        spec.from ?? HOT_WALLET,
        spec.to ?? MEMBER_WALLET,
        spec.value ?? 1_000_000n,
      ]);
  return {
    address: spec.token ?? TOKEN,
    topics: encoded.topics,
    data: encoded.data,
    index: spec.index,
    blockNumber: RECEIPT_BLOCK,
    transactionHash: TX,
    transactionIndex: 0,
    blockHash: '0xb10c',
    removed: false,
  };
}

function chain(spec: ChainSpec = {}): CeloRpcProvider {
  if (spec.down) {
    const down = new Error(spec.down);
    return {
      getBlockNumber: () => Promise.reject(down),
      getTransactionReceipt: () => Promise.reject(down),
    };
  }
  const receipt = spec.missing
    ? null
    : ({
        status: spec.status ?? 1,
        blockNumber:
          spec.blockNumber === undefined ? RECEIPT_BLOCK : spec.blockNumber,
        logs: (spec.logs ?? [{ index: 0 }]).map(transferLog),
      } as unknown as TransactionReceipt);
  return {
    getBlockNumber: () => Promise.resolve(spec.head ?? HEAD_BLOCK),
    getTransactionReceipt: () => Promise.resolve(receipt),
  };
}

function claimInput(
  over: Partial<CeloActionVerifierInput> = {},
): CeloActionVerifierInput {
  return {
    partner_key: 'minipay',
    event_id: 'evt-9b',
    action_key: 'transfer',
    chain_id: CELO,
    tx_hash: TX,
    log_index: 0,
    claimed_recipient: MEMBER_WALLET,
    chain_config: {
      chain_id: CELO,
      confirmations: 3,
      token_allowlist: [TOKEN],
    },
    ...over,
  };
}

function storedClaim(over: Record<string, unknown> = {}) {
  return {
    id: '6403000000000000000000c1',
    partner_key: 'otherpartner',
    chain_id: CELO,
    tx_hash: TX,
    log_index: 0,
    event_id: 'evt-earlier',
    token_address: TOKEN,
    recipient: MEMBER_WALLET,
    amount_minor: '1000000',
    confirmations: 11,
    createdAt: new Date('2026-12-01T05:00:00.000Z'),
    updatedAt: new Date('2026-12-01T05:00:00.000Z'),
    ...over,
  };
}

function makeSchemaPool(
  rawPool: Pool,
  schema: string,
): { query: Pool['query'] } & PgConnection {
  const setupSql = `SET search_path TO "${schema}";`;
  return {
    query: (async (text: string, values?: unknown[]) => {
      const client = await rawPool.connect();
      try {
        await client.query(setupSql);
        return await client.query(text, values);
      } finally {
        client.release();
      }
    }) as Pool['query'],
  };
}

type Step = {
  name: string;
  input: CeloActionVerifierInput;
  chain?: ChainSpec;
  seed?: Array<ReturnType<typeof storedClaim>>;
  refuseEventId?: string;
};

const STEPS: Step[] = [
  { name: '01-claim-stored', input: claimInput() },
  {
    name: '02-claim-stored-with-schema-casts',
    input: claimInput({
      partner_key: '  MiniPay  ',
      event_id: '  evt-padded  ',
      tx_hash: TX_UPPER,
      claimed_recipient: MEMBER_WALLET.toUpperCase().replace('0X', '0x'),
    }),
  },
  {
    name: '03-claim-other-log-of-a-claimed-tx',
    input: claimInput({ log_index: 1 }),
    chain: { logs: [{ index: 0 }, { index: 1, value: 25n }] },
    seed: [storedClaim()],
  },
  {
    name: '04-claim-same-log-claimed-on-another-chain',
    input: claimInput(),
    seed: [storedClaim({ chain_id: ALFAJORES })],
  },
  {
    name: '05-claim-duplicate-log-loses',
    input: claimInput({ tx_hash: TX_UPPER, event_id: 'evt-second' }),
    seed: [storedClaim()],
  },
  {
    name: '06-claim-duplicate-log-same-partner-new-event',
    input: claimInput({ event_id: 'evt-replayed' }),
    seed: [storedClaim({ partner_key: 'minipay', event_id: 'evt-9b' })],
  },
  {
    name: '07-claim-refused-by-the-store',
    input: claimInput({ event_id: 'evt-refused' }),
    refuseEventId: 'evt-refused',
  },
  {
    name: '08-claim-refused-by-the-schema',
    input: claimInput({ event_id: '   ' }),
  },
  {
    name: '09-claim-amount-above-safe-integer',
    input: claimInput(),
    chain: { logs: [{ index: 0, value: 2n ** 60n + 7n }] },
  },
  {
    name: '10-claim-at-exact-confirmations',
    input: claimInput(),
    chain: { head: RECEIPT_BLOCK + 2 },
  },
  {
    name: '11-reject-chain-mismatch-no-write',
    input: claimInput({ chain_id: ALFAJORES }),
  },
  {
    name: '12-reject-empty-allowlist-no-write',
    input: claimInput({
      chain_config: {
        chain_id: CELO,
        confirmations: 3,
        token_allowlist: ['not-an-address'],
      },
    }),
  },
  {
    name: '13-reject-rpc-down-no-write',
    input: claimInput(),
    chain: { down: 'connect ECONNREFUSED stub-rpc' },
  },
  {
    name: '14-reject-receipt-missing-no-write',
    input: claimInput(),
    chain: { missing: true },
  },
  {
    name: '15-reject-reverted-no-write',
    input: claimInput(),
    chain: { status: 0 },
  },
  {
    name: '16-reject-block-number-missing-no-write',
    input: claimInput(),
    chain: { blockNumber: null },
  },
  {
    name: '17-reject-confirmations-short-no-write',
    input: claimInput(),
    chain: { head: RECEIPT_BLOCK + 1 },
  },
  {
    name: '18-reject-log-index-missing-no-write',
    input: claimInput({ log_index: 4 }),
  },
  {
    name: '19-reject-not-a-transfer-no-write',
    input: claimInput(),
    chain: { logs: [{ index: 0, approval: true }] },
  },
  {
    name: '20-reject-token-not-allowlisted-no-write',
    input: claimInput(),
    chain: { logs: [{ index: 0, token: OTHER_TOKEN }] },
  },
  {
    name: '21-reject-self-transfer-no-write',
    input: claimInput(),
    chain: {
      logs: [{ index: 0, from: MEMBER_WALLET, to: MEMBER_WALLET }],
    },
  },
  {
    name: '22-reject-zero-amount-no-write',
    input: claimInput(),
    chain: { logs: [{ index: 0, value: 0n }] },
  },
  {
    name: '23-reject-other-recipient-no-write',
    input: claimInput({ claimed_recipient: OTHER_WALLET }),
  },
];

const replayed = new Set<string>();

function readRecording(name: string): {
  output: unknown;
  effects: {
    claims?: Array<{ op: string; row: Record<string, unknown> }>;
  };
} {
  replayed.add(`${name}.json`);
  return JSON.parse(
    readFileSync(path.join(RECORDINGS, `${name}.json`), 'utf8'),
  );
}

function unreplayed(): string[] {
  if (!existsSync(RECORDINGS)) return [];
  return readdirSync(RECORDINGS)
    .filter((f) => f.endsWith('.json') && !replayed.has(f))
    .sort();
}

describePostgres(
  'EvmChainReceiptVerifier claim pin, recorded parity on PostgreSQL 19 (#6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let partnerAdapter: PostgresPartnerAdapter;
    let rpc: CeloRpcProvider = chain();

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('evmchainrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      partnerAdapter = new PostgresPartnerAdapter(makeSchemaPool(pool, schema));
    });

    afterAll(async () => {
      try {
        expect(unreplayed()).toEqual([]);
      } finally {
        await server?.stop();
      }
    });

    beforeEach(() => {
      jest.useFakeTimers({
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
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    STEPS.forEach((step, position) => {
      it(step.name, async () => {
        await pool.query(
          `TRUNCATE "${schema}".partner_chain_claims RESTART IDENTITY`,
        );
        await pool.query(
          `ALTER TABLE "${schema}".partner_chain_claims DROP CONSTRAINT IF EXISTS chk_refuse_event`,
        );
        if (step.seed?.length) {
          for (const row of step.seed) {
            await pool.query(
              `INSERT INTO "${schema}".partner_chain_claims (
                 id, partner_key, chain_id, tx_hash, log_index, event_id,
                 token_address, recipient, amount_minor, confirmations, created_at, updated_at
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12::timestamptz)`,
              [
                row.id,
                row.partner_key,
                row.chain_id,
                row.tx_hash,
                row.log_index,
                row.event_id,
                row.token_address,
                row.recipient,
                row.amount_minor,
                row.confirmations,
                row.createdAt.toISOString(),
                row.updatedAt.toISOString(),
              ],
            );
          }
        }
        if (step.refuseEventId) {
          await pool.query(
            `ALTER TABLE "${schema}".partner_chain_claims ADD CONSTRAINT chk_refuse_event CHECK (event_id <> '${step.refuseEventId}')`,
          );
        }

        rpc = chain(step.chain);
        jest.setSystemTime(
          new Date(RECORDED_NOW.getTime() + (position + 1) * 60_000),
        );
        const verifier = new EvmChainReceiptVerifier(partnerAdapter, {
          create: () => rpc,
        });
        try {
          const actual = await verifier.verify(step.input);
          const recorded = readRecording(step.name);
          expect(actual).toEqual(recorded.output);

          const expectedInserted = (recorded.effects.claims ?? []).filter(
            (c) => c.op === 'inserted',
          );
          const seedCount = step.seed?.length ?? 0;
          const dbRows = await pool.query<{
            partner_key: string;
            chain_id: number;
            tx_hash: string;
            log_index: number;
            event_id: string;
            token_address: string;
            recipient: string;
            amount_minor: string;
            confirmations: number;
          }>(
            `SELECT partner_key, chain_id, tx_hash, log_index, event_id,
                    token_address, recipient, amount_minor, confirmations
             FROM "${schema}".partner_chain_claims
             ORDER BY id`,
          );
          expect(dbRows.rows).toHaveLength(seedCount + expectedInserted.length);
          if (expectedInserted.length === 1) {
            const expectedRow = expectedInserted[0].row;
            const inserted = dbRows.rows.find(
              (r) =>
                r.chain_id === expectedRow.chain_id &&
                r.tx_hash === expectedRow.tx_hash &&
                r.log_index === expectedRow.log_index,
            );
            expect(inserted).toEqual({
              partner_key: expectedRow.partner_key,
              chain_id: expectedRow.chain_id,
              tx_hash: expectedRow.tx_hash,
              log_index: expectedRow.log_index,
              event_id: expectedRow.event_id,
              token_address: expectedRow.token_address,
              recipient: expectedRow.recipient,
              amount_minor: expectedRow.amount_minor,
              confirmations: expectedRow.confirmations,
            });
          }
        } finally {
          if (step.refuseEventId) {
            await pool.query(
              `ALTER TABLE "${schema}".partner_chain_claims DROP CONSTRAINT IF EXISTS chk_refuse_event`,
            );
          }
        }
      });
    });
  },
);
