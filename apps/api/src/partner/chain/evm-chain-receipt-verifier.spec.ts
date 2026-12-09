import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Interface, type TransactionReceipt } from 'ethers';

import type { CeloActionVerifierInput } from './celo-action-verifier';
import {
  CELO_RPC_PROVIDER_FACTORY,
  EvmChainReceiptVerifier,
  type CeloRpcProvider,
  type CeloRpcProviderFactory,
} from './evm-chain-receipt-verifier';
import { PartnerPort } from '../partner.port';
import { partnerPortFromModels } from '../testing/partner-port-test-adapter';

const CELO_CHAIN_ID = 42_220;
const ALLOWLISTED_TOKEN = '0xceb0000000000000000000000000000000000001';
const OTHER_TOKEN = '0xdead000000000000000000000000000000000001';
const USER_WALLET = '0xabc0000000000000000000000000000000000042';
const PARTNER_HOT_WALLET = '0xdef0000000000000000000000000000000000099';

const ERC20 = new Interface([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

/**
 * Encode a Transfer log in the exact shape ethers' provider hands back for
 * `getTransactionReceipt(...).logs[i]`. `from`/`to` are indexed, so their
 * addresses live in topics[1] / topics[2]; the amount goes in `data`.
 */
function makeTransferLog(input: {
  index: number;
  token: string;
  from: string;
  to: string;
  value: bigint;
}) {
  const encoded = ERC20.encodeEventLog('Transfer', [
    input.from,
    input.to,
    input.value,
  ]);
  return {
    address: input.token,
    topics: encoded.topics,
    data: encoded.data,
    index: input.index,
    blockNumber: 100,
    transactionHash: '0xdeadbeef',
    transactionIndex: 0,
    blockHash: '0xblock',
    removed: false,
  };
}

/**
 * Build a minimum-viable `TransactionReceipt` shape covering only the
 * fields the verifier touches. Extra ethers fields are omitted rather
 * than mocked — a compile error here means the verifier is reaching for
 * something new and the mock needs updating.
 */
function makeReceipt(input: {
  logs: unknown[];
  status?: number;
  blockNumber?: number;
}): TransactionReceipt {
  return {
    logs: input.logs,
    status: input.status ?? 1,
    blockNumber: input.blockNumber ?? 100,
  } as unknown as TransactionReceipt;
}

function makeProviderFactory(
  provider: CeloRpcProvider,
): CeloRpcProviderFactory {
  return { create: () => provider };
}

/**
 * In-memory PartnerChainClaim collection. Only `create` is used by the
 * verifier — we track rows in an array so tests can peek at what was
 * persisted, and we simulate MongoServerError E11000 for
 * `(chain_id, tx_hash, log_index)` duplicates.
 */
class InMemoryClaimModel {
  public readonly rows: Array<Record<string, unknown>> = [];

  create = jest.fn(async (arg: Record<string, unknown>) => {
    const dup = this.rows.find(
      (r) =>
        r.chain_id === arg.chain_id &&
        r.tx_hash === arg.tx_hash &&
        r.log_index === arg.log_index,
    );
    if (dup) {
      const err = new Error('E11000') as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    this.rows.push({ ...arg });
    return arg;
  });
}

async function makeVerifier(
  model: InMemoryClaimModel,
  provider: CeloRpcProvider,
): Promise<EvmChainReceiptVerifier> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      EvmChainReceiptVerifier,
      {
        provide: PartnerPort,
        useValue: partnerPortFromModels({ chainClaims: model }),
      },
      {
        provide: CELO_RPC_PROVIDER_FACTORY,
        useValue: makeProviderFactory(provider),
      },
    ],
  }).compile();
  return moduleRef.get(EvmChainReceiptVerifier);
}

function baseInput(
  overrides: Partial<CeloActionVerifierInput> = {},
): CeloActionVerifierInput {
  return {
    partner_key: 'minipay',
    event_id: 'evt-1',
    action_key: 'transfer',
    chain_id: CELO_CHAIN_ID,
    tx_hash: '0xdeadbeef',
    log_index: 0,
    claimed_recipient: USER_WALLET,
    chain_config: {
      chain_id: CELO_CHAIN_ID,
      confirmations: 1,
      token_allowlist: [ALLOWLISTED_TOKEN],
    },
    ...overrides,
  };
}

describe('EvmChainReceiptVerifier', () => {
  describe('verify > given an unlisted token > then TOKEN_NOT_ALLOWLISTED', () => {
    it('rejects a Transfer whose contract is not in the allowlist without landing a claim row', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockResolvedValue(101),
        getTransactionReceipt: jest.fn().mockResolvedValue(
          makeReceipt({
            logs: [
              makeTransferLog({
                index: 0,
                token: OTHER_TOKEN,
                from: PARTNER_HOT_WALLET,
                to: USER_WALLET,
                value: 1_000_000n,
              }),
            ],
          }),
        ),
      };
      const verifier = await makeVerifier(model, provider);

      const result = await verifier.verify(baseInput());
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('TOKEN_NOT_ALLOWLISTED');
      }
      // Rejection must NOT pin the log — an unlisted token being blocked
      // once must remain blocked forever, not race in a legitimate later
      // claim.
      expect(model.rows).toHaveLength(0);
    });
  });

  describe('verify > given a self-transfer > then WASH_TRANSFER', () => {
    it('rejects a Transfer where from === to', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockResolvedValue(101),
        getTransactionReceipt: jest.fn().mockResolvedValue(
          makeReceipt({
            logs: [
              makeTransferLog({
                index: 0,
                token: ALLOWLISTED_TOKEN,
                from: USER_WALLET,
                to: USER_WALLET,
                value: 1_000_000n,
              }),
            ],
          }),
        ),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(baseInput());
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('WASH_TRANSFER');
      }
      expect(model.rows).toHaveLength(0);
    });
  });

  describe('verify > given a duplicate claim > then only the first pins', () => {
    it('rejects the second verification of the same log while the first survives', async () => {
      const model = new InMemoryClaimModel();
      const receipt = makeReceipt({
        logs: [
          makeTransferLog({
            index: 0,
            token: ALLOWLISTED_TOKEN,
            from: PARTNER_HOT_WALLET,
            to: USER_WALLET,
            value: 1_000_000n,
          }),
        ],
      });
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockResolvedValue(101),
        getTransactionReceipt: jest.fn().mockResolvedValue(receipt),
      };
      const verifier = await makeVerifier(model, provider);

      const first = await verifier.verify(baseInput());
      expect(first.ok).toBe(true);
      expect(model.rows).toHaveLength(1);

      // Second attempt: same tx_hash+log_index. The unique index refuses
      // the write; the verifier turns the E11000 into a WASH_TRANSFER
      // rejection ("this log has already been claimed").
      const second = await verifier.verify(baseInput());
      expect(second.ok).toBe(false);
      if (second.ok === false) {
        expect(second.reason).toBe('WASH_TRANSFER');
      }
      expect(model.rows).toHaveLength(1);
    });
  });

  describe('verify > given the claim store fails > then RPC_UNAVAILABLE (fail-closed, #6398 Part 9b)', () => {
    it('answers a store failure that is not a duplicate as persistence failed and logs it, never as accepted or duplicate', async () => {
      const model = new InMemoryClaimModel();
      model.create.mockRejectedValueOnce(new Error('claim store down'));
      const logged = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockResolvedValue(101),
        getTransactionReceipt: jest.fn().mockResolvedValue(
          makeReceipt({
            logs: [
              makeTransferLog({
                index: 0,
                token: ALLOWLISTED_TOKEN,
                from: PARTNER_HOT_WALLET,
                to: USER_WALLET,
                value: 1_000_000n,
              }),
            ],
          }),
        ),
      };
      try {
        const verifier = await makeVerifier(model, provider);
        const result = await verifier.verify(baseInput());
        expect(result).toEqual({
          ok: false,
          reason: 'RPC_UNAVAILABLE',
          detail: 'Chain claim persistence failed.',
        });
        expect(model.rows).toHaveLength(0);
        expect(logged).toHaveBeenCalledWith(
          'partner_chain_claims write failed for partner=minipay tx=0xdeadbeef log_index=0: claim store down',
        );
      } finally {
        logged.mockRestore();
      }
    });
  });

  describe('verify > given the RPC throws > then RPC_UNAVAILABLE (fail-closed)', () => {
    it('never silently accepts when the RPC is unreachable', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockRejectedValue(new Error('boom')),
        getTransactionReceipt: jest.fn().mockRejectedValue(new Error('boom')),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(baseInput());
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('RPC_UNAVAILABLE');
      }
      expect(model.rows).toHaveLength(0);
    });
  });

  describe('verify > given a chain_id mismatch > then CHAIN_ID_MISMATCH before spending an RPC round-trip', () => {
    it('never queries the RPC if the DTO chain_id disagrees with the partner config', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn(),
        getTransactionReceipt: jest.fn(),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(baseInput({ chain_id: 999_999 }));
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('CHAIN_ID_MISMATCH');
      }
      expect(provider.getBlockNumber).not.toHaveBeenCalled();
      expect(provider.getTransactionReceipt).not.toHaveBeenCalled();
    });
  });

  describe('verify > given a receipt with status=0 > then RECEIPT_FAILED', () => {
    it('rejects a reverted transaction outright', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockResolvedValue(101),
        getTransactionReceipt: jest.fn().mockResolvedValue(
          makeReceipt({
            status: 0,
            logs: [
              makeTransferLog({
                index: 0,
                token: ALLOWLISTED_TOKEN,
                from: PARTNER_HOT_WALLET,
                to: USER_WALLET,
                value: 1_000_000n,
              }),
            ],
          }),
        ),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(baseInput());
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('RECEIPT_FAILED');
      }
    });
  });

  describe('verify > given insufficient confirmations > then CONFIRMATIONS_INSUFFICIENT', () => {
    it('rejects when the receipt is fresher than the partner-configured threshold', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        // receipt at block 100, current head at block 100 → 1 confirm;
        // required 5 → rejected.
        getBlockNumber: jest.fn().mockResolvedValue(100),
        getTransactionReceipt: jest.fn().mockResolvedValue(
          makeReceipt({
            blockNumber: 100,
            logs: [
              makeTransferLog({
                index: 0,
                token: ALLOWLISTED_TOKEN,
                from: PARTNER_HOT_WALLET,
                to: USER_WALLET,
                value: 1_000_000n,
              }),
            ],
          }),
        ),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(
        baseInput({
          chain_config: {
            chain_id: CELO_CHAIN_ID,
            confirmations: 5,
            token_allowlist: [ALLOWLISTED_TOKEN],
          },
        }),
      );
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('CONFIRMATIONS_INSUFFICIENT');
      }
    });
  });

  describe('verify > given an empty allowlist > then TOKEN_NOT_ALLOWLISTED (fail-closed)', () => {
    it('refuses every log when the partner has no allowlisted tokens', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        // Must never be called — the empty-allowlist check short-circuits
        // before the RPC round-trip.
        getBlockNumber: jest.fn(),
        getTransactionReceipt: jest.fn(),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(
        baseInput({
          chain_config: {
            chain_id: CELO_CHAIN_ID,
            confirmations: 1,
            token_allowlist: [],
          },
        }),
      );
      expect(result.ok).toBe(false);
      if (result.ok === false) {
        expect(result.reason).toBe('TOKEN_NOT_ALLOWLISTED');
      }
      expect(provider.getBlockNumber).not.toHaveBeenCalled();
    });
  });

  describe('verify > given a happy path > then it lands a claim with the decoded amount', () => {
    it('returns ok=true and pins (chain_id, tx_hash, log_index)', async () => {
      const model = new InMemoryClaimModel();
      const provider: CeloRpcProvider = {
        getBlockNumber: jest.fn().mockResolvedValue(102),
        getTransactionReceipt: jest.fn().mockResolvedValue(
          makeReceipt({
            blockNumber: 100,
            logs: [
              makeTransferLog({
                index: 0,
                token: ALLOWLISTED_TOKEN,
                from: PARTNER_HOT_WALLET,
                to: USER_WALLET,
                value: 250_000n,
              }),
            ],
          }),
        ),
      };
      const verifier = await makeVerifier(model, provider);
      const result = await verifier.verify(baseInput());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.amount_minor).toBe(250_000);
        expect(result.token_address).toBe(ALLOWLISTED_TOKEN);
        expect(result.recipient).toBe(USER_WALLET);
        // 100 → 102 = 3 confirmations (inclusive)
        expect(result.confirmations).toBe(3);
      }
      expect(model.rows).toHaveLength(1);
      expect(model.rows[0]).toMatchObject({
        partner_key: 'minipay',
        chain_id: CELO_CHAIN_ID,
        tx_hash: '0xdeadbeef',
        log_index: 0,
        token_address: ALLOWLISTED_TOKEN,
        recipient: USER_WALLET,
        amount_minor: '250000',
      });
    });
  });
});
