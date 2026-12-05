import { Interface, type TransactionReceipt } from 'ethers';
import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import type { CeloActionVerifierInput } from './celo-action-verifier';
import {
  EvmChainReceiptVerifier,
  type CeloRpcProvider,
} from './evm-chain-receipt-verifier';
import {
  PartnerChainClaim,
  PartnerChainClaimSchema,
} from '../schemas/partner-chain-claim.schema';
import { partnerPortFromModels } from '../testing/partner-port-test-adapter';

/**
 * #6587 against a REAL Mongo and the real PartnerChainClaim schema. The unit
 * spec fakes the claim model, so its `create` never runs the schema's
 * validators. Here the verifier's claim insert runs them, which shows that
 * the row is written with the partner's event id and that a second claim of
 * the same log still loses to the unique index. Skipped unless
 * QA_LOCAL_MONGO_URI (or MONGO_URI) is a loopback URI; runs in its own
 * database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(
  process.env.QA_LOCAL_MONGO_URI ?? process.env.MONGO_URI,
);
const suite = baseMongoUri ? describe : describe.skip;

const CELO_CHAIN_ID = 42_220;
const TOKEN = '0xceb0000000000000000000000000000000000001';
const USER_WALLET = '0xabc0000000000000000000000000000000000042';
const HOT_WALLET = '0xdef0000000000000000000000000000000000099';

const ERC20 = new Interface([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

function provider(): CeloRpcProvider {
  const encoded = ERC20.encodeEventLog('Transfer', [
    HOT_WALLET,
    USER_WALLET,
    1_000_000n,
  ]);
  const receipt = {
    status: 1,
    blockNumber: 100,
    logs: [
      {
        address: TOKEN,
        topics: encoded.topics,
        data: encoded.data,
        index: 0,
        blockNumber: 100,
        transactionHash: '0xdeadbeef',
        transactionIndex: 0,
        blockHash: '0xblock',
        removed: false,
      },
    ],
  } as unknown as TransactionReceipt;
  return {
    getBlockNumber: jest.fn().mockResolvedValue(101),
    getTransactionReceipt: jest.fn().mockResolvedValue(receipt),
  };
}

function input(eventId: string): CeloActionVerifierInput {
  return {
    partner_key: 'minipay',
    event_id: eventId,
    action_key: 'transfer',
    chain_id: CELO_CHAIN_ID,
    tx_hash: '0xDEADBEEF',
    log_index: 0,
    claimed_recipient: USER_WALLET,
    chain_config: {
      chain_id: CELO_CHAIN_ID,
      confirmations: 1,
      token_allowlist: [TOKEN],
    },
  };
}

suite('EvmChainReceiptVerifier claim pin on a real Mongo (#6587)', () => {
  jest.setTimeout(60_000);

  const database = `partner_chain_claim_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let claimModel: mongoose.Model<PartnerChainClaim>;
  let verifier: EvmChainReceiptVerifier;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    claimModel = connection.model<PartnerChainClaim>(
      PartnerChainClaim.name,
      PartnerChainClaimSchema,
    );
    await claimModel.createCollection();
    await claimModel.syncIndexes();
    verifier = new EvmChainReceiptVerifier(
      partnerPortFromModels({ chainClaims: claimModel }),
      {
        create: provider,
      },
    );
  });

  afterAll(async () => {
    await connection?.db?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await claimModel.deleteMany({});
  });

  it('accepts the transfer and stores the partner event id on the pin', async () => {
    const result = await verifier.verify(input('evt-1'));

    expect(result.ok).toBe(true);
    const rows = await claimModel.find({}).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_id).toBe('evt-1');
    expect(rows[0].tx_hash).toBe('0xdeadbeef');
  });

  it('answers a second claim of the same log as already claimed', async () => {
    await verifier.verify(input('evt-1'));

    const second = await verifier.verify(input('evt-2'));

    expect(second.ok).toBe(false);
    if (second.ok === false) {
      expect(second.reason).toBe('WASH_TRANSFER');
      expect(second.detail).toContain('duplicate claim');
    }
    const rows = await claimModel.find({}).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_id).toBe('evt-1');
  });
});
