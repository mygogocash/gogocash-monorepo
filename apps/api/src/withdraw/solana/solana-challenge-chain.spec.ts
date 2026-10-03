import { encodeBase58 } from './solana-base58';
import {
  SolanaChallengeChainReader,
  decodeSplTokenAccount,
  evaluateSolanaChallengeAccounts,
  type SolanaChallengeChainTarget,
} from './solana-challenge-chain';
import type { SolanaRawAccount } from './solana-rpc.client';

const key = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const bytesOf = (address: string) => {
  // Test keys are `fill(n)`, so the byte is recoverable from the map below.
  const n = KEY_BYTES.get(address);
  if (n === undefined) throw new Error('unknown test key');
  return new Uint8Array(32).fill(n);
};
const KEY_BYTES = new Map<string, number>();
const named = (n: number) => {
  const k = key(n);
  KEY_BYTES.set(k, n);
  return k;
};

const SYSTEM = '11111111111111111111111111111111';
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

const TARGET: SolanaChallengeChainTarget = {
  cluster: 'devnet',
  programId: named(1),
  usdcMint: named(2),
  vault: named(3),
  vaultTokenAccount: named(4),
  claimAuthority: named(5),
  recipient: named(6),
  recipientTokenAccount: named(7),
};
const OTHER = named(9);

function vaultData(
  overrides: Partial<{
    paused: number;
    decimals: number;
    mint: string;
    vaultTokenAccount: string;
    claimAuthority: string;
    maxPerClaim: bigint;
    version: number;
  }> = {},
): Uint8Array {
  const data = new Uint8Array(324);
  data.set(Buffer.from('d308e82b02987577', 'hex'), 0);
  data[8] = overrides.version ?? 1;
  data[9] = 255;
  data[10] = overrides.paused ?? 0;
  data[11] = overrides.decimals ?? 6;
  data.set(bytesOf(overrides.mint ?? TARGET.usdcMint), 12);
  data.set(
    bytesOf(overrides.vaultTokenAccount ?? TARGET.vaultTokenAccount),
    44,
  );
  data.set(bytesOf(OTHER), 76);
  data.set(bytesOf(OTHER), 140);
  data.set(bytesOf(overrides.claimAuthority ?? TARGET.claimAuthority), 172);
  new DataView(data.buffer).setBigUint64(
    204,
    overrides.maxPerClaim ?? 5_000_000n,
    true,
  );
  return data;
}

function tokenData(
  mint: string,
  owner: string,
  amount: bigint,
  state = 1,
): Uint8Array {
  const data = new Uint8Array(165);
  data.set(bytesOf(mint), 0);
  data.set(bytesOf(owner), 32);
  new DataView(data.buffer).setBigUint64(64, amount, true);
  data[108] = state;
  return data;
}

const account = (
  owner: string,
  data: Uint8Array,
  executable = false,
): SolanaRawAccount => ({ owner, executable, lamports: 1n, data });

function healthy(): (SolanaRawAccount | null)[] {
  return [
    account(TARGET.programId, vaultData()),
    account(TOKEN, tokenData(TARGET.usdcMint, TARGET.vault, 9_000_000n)),
    null,
    null,
  ];
}

describe('Solana challenge chain reads (contract v0 §7.1 steps 5 and 6)', () => {
  describe('decodeSplTokenAccount', () => {
    it('reads mint, owner, amount and state at the classic offsets', () => {
      expect(
        decodeSplTokenAccount(
          account(TOKEN, tokenData(TARGET.usdcMint, TARGET.recipient, 42n, 2)),
        ),
      ).toEqual({
        mint: TARGET.usdcMint,
        owner: TARGET.recipient,
        amount: 42n,
        state: 2,
      });
    });

    it.each([
      ['an absent account', null],
      ['a Token-2022 or other owner', account(OTHER, new Uint8Array(165))],
      ['a wrong size', account(TOKEN, new Uint8Array(170))],
    ])('%s > null', (_label, input) => {
      expect(decodeSplTokenAccount(input)).toBeNull();
    });
  });

  describe('evaluateSolanaChallengeAccounts', () => {
    it('a healthy vault, absent recipient and absent ATA > ok with the cap, the balance and no ATA', () => {
      expect(evaluateSolanaChallengeAccounts(TARGET, healthy())).toEqual({
        ok: true,
        maxPerClaimAtomic: 5_000_000n,
        vaultBalanceAtomic: 9_000_000n,
        recipientAtaExists: false,
      });
    });

    it('a System-owned recipient with a live USDC ATA it owns > ok, ATA exists', () => {
      const accounts = healthy();
      accounts[2] = account(SYSTEM, new Uint8Array(0));
      accounts[3] = account(
        TOKEN,
        tokenData(TARGET.usdcMint, TARGET.recipient, 0n),
      );
      expect(evaluateSolanaChallengeAccounts(TARGET, accounts)).toMatchObject({
        ok: true,
        recipientAtaExists: true,
      });
    });

    const cases: Array<
      [string, (accounts: (SolanaRawAccount | null)[]) => void, string]
    > = [
      ['the vault is absent', (a) => (a[0] = null), 'maintenance'],
      [
        'the vault is owned by another program',
        (a) => (a[0] = account(OTHER, vaultData())),
        'maintenance',
      ],
      [
        'the vault layout version is unknown',
        (a) => (a[0] = account(TARGET.programId, vaultData({ version: 2 }))),
        'maintenance',
      ],
      [
        'the program is paused',
        (a) => (a[0] = account(TARGET.programId, vaultData({ paused: 1 }))),
        'paused',
      ],
      [
        'the claim authority differs',
        (a) =>
          (a[0] = account(
            TARGET.programId,
            vaultData({ claimAuthority: OTHER }),
          )),
        'maintenance',
      ],
      [
        'the vault mint differs',
        (a) => (a[0] = account(TARGET.programId, vaultData({ mint: OTHER }))),
        'maintenance',
      ],
      [
        'the vault token account differs',
        (a) =>
          (a[0] = account(
            TARGET.programId,
            vaultData({ vaultTokenAccount: OTHER }),
          )),
        'maintenance',
      ],
      [
        'the vault token account is frozen',
        (a) =>
          (a[1] = account(
            TOKEN,
            tokenData(TARGET.usdcMint, TARGET.vault, 9n, 2),
          )),
        'maintenance',
      ],
      [
        'the recipient is a program-owned account',
        (a) => (a[2] = account(OTHER, new Uint8Array(8))),
        'recipient_invalid',
      ],
      [
        'the recipient is executable',
        (a) => (a[2] = account(SYSTEM, new Uint8Array(0), true)),
        'recipient_invalid',
      ],
      [
        'the recipient ATA is frozen',
        (a) =>
          (a[3] = account(
            TOKEN,
            tokenData(TARGET.usdcMint, TARGET.recipient, 0n, 2),
          )),
        'recipient_invalid',
      ],
      [
        'the recipient ATA is owned by someone else',
        (a) => (a[3] = account(TOKEN, tokenData(TARGET.usdcMint, OTHER, 0n))),
        'recipient_invalid',
      ],
      [
        'the recipient ATA is not a USDC account',
        (a) => (a[3] = account(TOKEN, tokenData(OTHER, TARGET.recipient, 0n))),
        'recipient_invalid',
      ],
    ];

    it.each(cases)('%s > %s', (_label, mutate, refusal) => {
      const accounts = healthy();
      mutate(accounts);
      expect(evaluateSolanaChallengeAccounts(TARGET, accounts)).toMatchObject({
        ok: false,
        refusal,
      });
    });

    it('checks program state before the recipient (step 5 before step 6)', () => {
      const accounts = healthy();
      accounts[0] = account(TARGET.programId, vaultData({ paused: 1 }));
      accounts[2] = account(OTHER, new Uint8Array(8));
      expect(evaluateSolanaChallengeAccounts(TARGET, accounts)).toMatchObject({
        refusal: 'paused',
      });
    });
  });

  describe('SolanaChallengeChainReader', () => {
    function reader(
      rpc: Record<string, jest.Mock>,
      env: NodeJS.ProcessEnv = { SOLANA_RPC_URL: 'https://rpc.invalid/key' },
      watcher: unknown = null,
    ) {
      const factory = jest.fn(() => rpc as never);
      const railState = {
        findOne: jest.fn(() => ({
          lean: () => ({
            exec: async () => {
              if (watcher instanceof Error) throw watcher;
              return watcher;
            },
          }),
        })),
      };
      return {
        factory,
        reader: new SolanaChallengeChainReader(
          factory,
          env,
          railState as never,
        ),
      };
    }

    it('reads the four accounts at confirmed after a matching genesis', async () => {
      const rpc = {
        getGenesisHash: jest.fn(async () => DEVNET_GENESIS),
        getMultipleAccounts: jest.fn(async () => ({
          contextSlot: 1n,
          accounts: healthy(),
        })),
      };
      const { reader: subject } = reader(rpc);

      await expect(subject.readChallengeState(TARGET)).resolves.toMatchObject({
        ok: true,
      });
      expect(rpc.getMultipleAccounts).toHaveBeenCalledWith(
        [
          TARGET.vault,
          TARGET.vaultTokenAccount,
          TARGET.recipient,
          TARGET.recipientTokenAccount,
        ],
        { commitment: 'confirmed' },
      );
    });

    it('a genesis mismatch > maintenance, and the accounts are never read', async () => {
      const rpc = {
        getGenesisHash: jest.fn(async () => OTHER),
        getMultipleAccounts: jest.fn(),
      };
      const { reader: subject } = reader(rpc);

      await expect(subject.readChallengeState(TARGET)).resolves.toMatchObject({
        ok: false,
        refusal: 'maintenance',
      });
      expect(rpc.getMultipleAccounts).not.toHaveBeenCalled();
    });

    it('an RPC failure > maintenance, never a throw', async () => {
      const rpc = {
        getGenesisHash: jest.fn(async () => DEVNET_GENESIS),
        getMultipleAccounts: jest.fn(async () => {
          throw new Error('fetch failed https://rpc.invalid/key');
        }),
      };
      const { reader: subject } = reader(rpc);

      await expect(subject.readChallengeState(TARGET)).resolves.toEqual({
        ok: false,
        refusal: 'maintenance',
        cause: 'rpc_unavailable',
      });
    });

    it('no SOLANA_RPC_URL > maintenance, and no client is ever built', async () => {
      const { reader: subject, factory } = reader({}, {});

      await expect(subject.readChallengeState(TARGET)).resolves.toMatchObject({
        refusal: 'maintenance',
      });
      expect(factory).not.toHaveBeenCalled();
    });

    it('parses the watcher observation, and reads unknown values as null', async () => {
      const at = new Date('2026-10-02T06:00:00.000Z');
      await expect(
        reader(
          {},
          {},
          {
            _id: 'watcher',
            observed_at: at,
            paused: false,
            max_per_claim: '5000000',
          },
        ).reader.readWatcherObservation(),
      ).resolves.toEqual({
        observedAt: at,
        paused: false,
        maxPerClaimAtomic: 5_000_000n,
      });
      await expect(
        reader(
          {},
          {},
          {
            observed_at: 'yesterday',
            paused: 'no',
            max_per_claim: 5000000,
          },
        ).reader.readWatcherObservation(),
      ).resolves.toEqual({
        observedAt: null,
        paused: null,
        maxPerClaimAtomic: null,
      });
      await expect(
        reader({}, {}, new Error('down')).reader.readWatcherObservation(),
      ).resolves.toEqual({
        observedAt: null,
        paused: null,
        maxPerClaimAtomic: null,
      });
    });
  });
});
