import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Interface, type TransactionReceipt } from 'ethers';
import mongoose, { type Connection, type Model } from 'mongoose';

import type { EffectSource } from 'src/test-support/recorded-response';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import type { CeloActionVerifierInput } from './celo-action-verifier';
import {
  EvmChainReceiptVerifier,
  type CeloRpcProvider,
} from './evm-chain-receipt-verifier';
import {
  PARTNER_CHAIN_CLAIM_COLLECTION,
  PartnerChainClaim,
  PartnerChainClaimSchema,
} from '../schemas/partner-chain-claim.schema';
import { partnerPortFromModels } from '../testing/partner-port-test-adapter';

/**
 * #6398 Part 9b PR A. What `EvmChainReceiptVerifier` sends to MongoDB today,
 * recorded before its `PartnerChainClaim` write moves behind the layer. The
 * partner suite (`partner.recorded.mongo.spec.ts`) hands ingest a stub
 * verifier, so the claim pin itself was never recorded.
 *
 * Each step replays one `verify` call on a throwaway database
 * (`npm run test:mongo`; skipped unless `QA_LOCAL_MONGO_URI` is loopback)
 * and compares the answer, the log lines, the commands sent to
 * `partner_chain_claims` and the rows changed there with JSON under
 * `src/test-support/recorded/partner-chain/`. The RPC is a stub; only the
 * claim store is real, with its unique `(chain_id, tx_hash, log_index)`
 * index built. A step's seed rows are written through a second connection
 * that does not monitor commands, before the step starts.
 *
 * Addresses and hashes are synthetic.
 */
const RECORDED_NOW = new Date('2026-12-02T05:00:00.000Z');

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDINGS = path.join(
  __dirname,
  '../../test-support/recorded/partner-chain',
);
const CLAIMS = PARTNER_CHAIN_CLAIM_COLLECTION;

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

/** A stub RPC: one receipt at `TX` (or none), and a head block. */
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

/** A claim row another verify call stored earlier, as the schema keeps it. */
function storedClaim(over: Record<string, unknown> = {}) {
  return {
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
    __v: 0,
    ...over,
  };
}

type Step = {
  name: string;
  input: CeloActionVerifierInput;
  chain?: ChainSpec;
  seed?: Record<string, unknown>[];
  /** A `collMod` validator that refuses the claim insert at the store. */
  refuse?: Record<string, unknown>;
};

const STEPS: Step[] = [
  {
    name: '01-claim-stored',
    input: claimInput(),
  },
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
    refuse: { event_id: { $ne: 'evt-refused' } },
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

describeLocalMongo(
  'EvmChainReceiptVerifier claim pin, recorded before the port (#6398 Part 9b)',
  () => {
    jest.setTimeout(120_000);

    let connection: Connection;
    let side: Connection;
    let databaseName = '';
    let claims: Model<PartnerChainClaim>;
    let rpc: CeloRpcProvider = chain();

    const replay = recordedServiceCalls(RECORDINGS, {
      effects: {
        logs: loggerLines(() => databaseName),
        commands: mongoCommandLog(() => connection, [CLAIMS]),
        claims: changedRowsIn(() => side, CLAIMS, { omitInsertedId: true }),
      },
    });

    /** The one place the verifier is built, so the move changes one line. */
    function openVerifier(model: Model<PartnerChainClaim>) {
      return new EvmChainReceiptVerifier(
        partnerPortFromModels({ chainClaims: model }),
        {
          create: () => rpc,
        },
      );
    }

    beforeAll(async () => {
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
      const database = `recorded_partner_chain_${process.pid}_${Date.now()}`;
      const uri = localMongoDatabaseUri(baseMongoUri!, database);
      connection = await mongoose
        .createConnection(uri, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      side = await mongoose
        .createConnection(uri, { autoIndex: false, autoCreate: false })
        .asPromise();
      databaseName = connection.db!.databaseName;
      claims = connection.model<PartnerChainClaim>(
        PartnerChainClaim.name,
        PartnerChainClaimSchema,
      );
      await claims.createCollection();
      await claims.createIndexes();
      if (claims.collection.name !== CLAIMS) {
        throw new Error(`claim collection is ${claims.collection.name}`);
      }
    });

    afterAll(async () => {
      await side?.close();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      checkEveryStepReplayed(replay.unreplayed(), RECORDINGS, jestRunFilter());
    });

    async function setValidator(validator: Record<string, unknown> | null) {
      await side.db!.command(
        validator
          ? {
              collMod: CLAIMS,
              validator,
              validationLevel: 'strict',
              validationAction: 'error',
            }
          : { collMod: CLAIMS, validator: {}, validationLevel: 'off' },
      );
    }

    STEPS.forEach((step, position) => {
      it(step.name, async () => {
        rpc = chain(step.chain);
        jest.setSystemTime(
          new Date(RECORDED_NOW.getTime() + (position + 1) * 60_000),
        );
        const verifier = openVerifier(claims);
        try {
          await replay(
            step.name,
            {
              service: 'EvmChainReceiptVerifier',
              method: 'verify',
              input: step.input,
              chain: describeChain(step.chain),
              seed: step.seed ?? [],
              refuse: step.refuse ?? null,
            },
            () => verifier.verify(step.input),
            async () => {
              await side.collection(CLAIMS).deleteMany({});
              if (step.seed?.length) {
                // Copies: insertMany stamps an `_id` on what it is given,
                // and the step's call names the seed.
                await side
                  .collection(CLAIMS)
                  .insertMany(step.seed.map((row) => ({ ...row })));
              }
              if (step.refuse) await setValidator(step.refuse);
            },
          );
        } finally {
          if (step.refuse) await setValidator(null);
        }
      });
    });
  },
);

/** The stub chain as plain JSON, so a step's file names what the RPC said. */
function describeChain(spec: ChainSpec = {}): Record<string, unknown> {
  return {
    logs: (spec.logs ?? [{ index: 0 }]).map((log) => ({
      index: log.index,
      event: log.approval ? 'Approval' : 'Transfer',
      token: log.token ?? TOKEN,
      from: log.from ?? HOT_WALLET,
      to: log.to ?? MEMBER_WALLET,
      value: String(log.value ?? 1_000_000n),
    })),
    status: spec.status ?? 1,
    blockNumber:
      spec.blockNumber === undefined ? RECEIPT_BLOCK : spec.blockNumber,
    head: spec.head ?? HEAD_BLOCK,
    missing: spec.missing ?? false,
    down: spec.down ?? null,
  };
}

/**
 * Nest `Logger` lines of one step (log, warn, error), each cut before its
 * first stack frame and with the run's database name written as `<database>`.
 */
function loggerLines(databaseName: () => string): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  const clean = (message: unknown) => {
    const text = String(message).split('\n    at ')[0];
    const database = databaseName();
    return database ? text.split(database).join('<database>') : text;
  };
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: clean(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}
