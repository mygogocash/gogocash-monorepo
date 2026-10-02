import { decodeStrictBase58 } from './solana-base58';
import {
  GENESIS_CACHE_MS,
  SolanaChainProbe,
  type SolanaChainProbeTarget,
} from './solana-chain-probe';
import {
  SolanaRpcError,
  type SolanaParsedAccount,
  type SolanaProgramAccount,
  type SolanaRpc,
} from './solana-rpc.client';

const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const PROGRAM_DATA = '5TKnZEGM435amgcnJX53LoPoiTsYA3yxUMFmd6UvLF7g';
const VAULT = '4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG';
const OTHER_VAULT = '2eDusayXKM6xkoo86HM2iYjVuJtizTwAL9qvrFpZTinb';

// Roles from the §3.2 V1 decode vector, plus distinct rail keys.
const ADMIN = 'DbT4Ga79iuKxMZaZu4uXwkwijdtVjHXU9eHKHDuLvgth';
const GUARDIAN = 'EMGzPrfWeBk7E8vyrorptmRVUHtSFMhVkQKQGNSz8fFk';
const CLAIM = 'iKBifpskDNLCbcbVQgWiPYXToJGr4ou8gxsdU92W843';
const FEE_PAYER = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const UPGRADE = 'CgjjwVZpirGFVos8ugDeYXLVCbnbikEhTM2JUsD58wQZ';

const VAULT_V1 = Buffer.from(
  'd308e82b0298757701fe01063b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b7790608df002ea7ad9e88ce36000f85568c63289a49ddb5ad5c2e62d1ef6ee076f8cf409e6538c6bb1f73e0018299d2baa571fb466bbc997d040e1dfcef3a49b10e363542b95c2a0000000000000000000000000000000000000000000000000000000000000000c659a02bdcd91d24d2608551c37a158ca8fe04fde0365b347de421756e22f2b70a955ff259cacd683426a5247f00cc6d836abe6e88a776cf86397852dbd90c04404b4c0000000000002d310100000000f850000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  'hex',
);

function vaultData(
  roles: { admin?: string; pending?: string; guardian?: string } = {},
): Uint8Array {
  const data = Buffer.from(VAULT_V1);
  const put = (offset: number, key: string | undefined) => {
    if (key) data.set(decodeStrictBase58(key, 32)!, offset);
  };
  put(76, roles.admin);
  put(108, roles.pending);
  put(140, roles.guardian);
  return data;
}

const TARGET: SolanaChainProbeTarget = {
  cluster: 'devnet',
  programId: PROGRAM,
  vault: VAULT,
  claimAuthority: CLAIM,
  feePayer: FEE_PAYER,
  upgradeAuthority: UPGRADE,
  deploySlot: 412345678n,
};

const programAccount = (
  overrides: Partial<SolanaParsedAccount> = {},
  programData: string = PROGRAM_DATA,
): SolanaParsedAccount => ({
  executable: true,
  owner: LOADER,
  parsed: {
    program: 'bpf-upgradeable-loader',
    type: 'program',
    info: { programData },
  },
  ...overrides,
});

const programDataAccount = (
  info: Record<string, unknown> = { authority: UPGRADE, slot: 412345678 },
  type = 'programData',
): SolanaParsedAccount => ({
  executable: false,
  owner: LOADER,
  parsed: { program: 'bpf-upgradeable-loader', type, info },
});

interface FakeChain {
  genesis?: string | Error;
  program?: SolanaParsedAccount | null | Error;
  programData?: SolanaParsedAccount | null | Error;
  accounts?: readonly SolanaProgramAccount[] | Error;
}

function fakeRpc(chain: FakeChain = {}) {
  const resolve = <T>(value: T | Error): Promise<T> =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  const rpc = {
    getGenesisHash: jest.fn(() => resolve(chain.genesis ?? DEVNET_GENESIS)),
    getParsedAccountInfo: jest.fn((address: string) => {
      if (address === PROGRAM) {
        return resolve(
          chain.program === undefined ? programAccount() : chain.program,
        );
      }
      return resolve(
        chain.programData === undefined
          ? programDataAccount()
          : chain.programData,
      );
    }),
    getProgramAccounts: jest.fn(() =>
      resolve(chain.accounts ?? [{ pubkey: VAULT, data: vaultData() }]),
    ),
  };
  return rpc as typeof rpc & SolanaRpc;
}

const rpcDown = () => new SolanaRpcError('timeout', 'Solana RPC timed out');

describe('SolanaChainProbe', () => {
  it('given a healthy deployment > then nothing is incomplete and nothing halts', async () => {
    const rpc = fakeRpc();
    const result = await new SolanaChainProbe(rpc).check(TARGET);

    expect(result).toEqual({ reasons: [], haltCauses: [] });
    expect(rpc.getProgramAccounts).toHaveBeenCalledWith(PROGRAM, [
      { dataSize: 324 },
      { memcmp: { offset: 172, bytes: CLAIM } },
    ]);
  });

  describe('genesis (§2.1, §7.7)', () => {
    it('given another cluster genesis > then genesis_mismatch, and no further call', async () => {
      const rpc = fakeRpc({ genesis: MAINNET_GENESIS });
      expect(await new SolanaChainProbe(rpc).check(TARGET)).toEqual({
        reasons: ['genesis_mismatch'],
        haltCauses: [],
      });
      expect(rpc.getParsedAccountInfo).not.toHaveBeenCalled();
    });

    it('given an RPC failure > then rpc_unavailable, which never halts', async () => {
      expect(
        await new SolanaChainProbe(fakeRpc({ genesis: rpcDown() })).check(
          TARGET,
        ),
      ).toEqual({ reasons: ['rpc_unavailable'], haltCauses: [] });
    });

    it('caches a good genesis for at most 60 s, and never caches a failure', async () => {
      let now = 1_000_000;
      const rpc = fakeRpc();
      const probe = new SolanaChainProbe(rpc, () => now);

      await probe.check(TARGET);
      now += GENESIS_CACHE_MS - 1;
      await probe.check(TARGET);
      expect(rpc.getGenesisHash).toHaveBeenCalledTimes(1);

      now += 1;
      await probe.check(TARGET);
      expect(rpc.getGenesisHash).toHaveBeenCalledTimes(2);
      expect(GENESIS_CACHE_MS).toBeLessThanOrEqual(60_000);

      const failing = fakeRpc({ genesis: rpcDown() });
      const cold = new SolanaChainProbe(failing, () => now);
      await cold.checkGenesis('devnet');
      await cold.checkGenesis('devnet');
      expect(failing.getGenesisHash).toHaveBeenCalledTimes(2);
    });
  });

  describe('program account (§2.4)', () => {
    it.each([
      ['missing (the v0 placeholder)', null],
      ['not executable', programAccount({ executable: false })],
      [
        'owned by another loader',
        programAccount({
          owner: 'BPFLoader2111111111111111111111111111111111',
        }),
      ],
      [
        'raw bytes instead of a parsed program',
        programAccount({ parsed: null }),
      ],
      [
        'parsed as something else',
        programAccount({
          parsed: {
            program: 'bpf-upgradeable-loader',
            type: 'buffer',
            info: {},
          },
        }),
      ],
      ['a non-base58 programData', programAccount({}, 'not base58')],
    ])(
      'given it is %s > then program_not_executable, and nothing else is probed',
      async (_label, program) => {
        const rpc = fakeRpc({ program });
        expect(await new SolanaChainProbe(rpc).check(TARGET)).toEqual({
          reasons: ['program_not_executable'],
          haltCauses: [],
        });
        expect(rpc.getProgramAccounts).not.toHaveBeenCalled();
      },
    );
  });

  describe('ProgramData pins (§7.7)', () => {
    it('given another upgrade authority > then incomplete and a halt cause with observed values only', async () => {
      const result = await new SolanaChainProbe(
        fakeRpc({
          programData: programDataAccount({
            authority: ADMIN,
            slot: 412345678,
          }),
        }),
      ).check(TARGET);

      expect(result.reasons).toEqual(['program_upgrade_authority_mismatch']);
      expect(result.haltCauses).toEqual([
        {
          reason: 'program_pin_mismatch',
          key: `program_pin_mismatch:${ADMIN}:412345678`,
          evidence: {
            program_id: PROGRAM,
            program_data: PROGRAM_DATA,
            observed_upgrade_authority: ADMIN,
            observed_deploy_slot: '412345678',
          },
        },
      ]);
    });

    it('given another deploy slot > then incomplete and a halt cause', async () => {
      const result = await new SolanaChainProbe(
        fakeRpc({
          programData: programDataAccount({
            authority: UPGRADE,
            slot: 412345679,
          }),
        }),
      ).check(TARGET);
      expect(result.reasons).toEqual(['program_deploy_slot_mismatch']);
      expect(result.haltCauses.map((cause) => cause.key)).toEqual([
        `program_pin_mismatch:${UPGRADE}:412345679`,
      ]);
    });

    it('given an immutable program (no authority) > then the pin does not match', async () => {
      const result = await new SolanaChainProbe(
        fakeRpc({
          programData: programDataAccount({ authority: null, slot: 412345678 }),
        }),
      ).check(TARGET);
      expect(result.reasons).toEqual(['program_upgrade_authority_mismatch']);
      expect(result.haltCauses[0].key).toBe(
        'program_pin_mismatch:none:412345678',
      );
    });

    it.each([
      ['missing', null],
      ['parsed as another type', programDataAccount(undefined, 'program')],
      [
        'a string slot',
        programDataAccount({ authority: UPGRADE, slot: '412345678' }),
      ],
      [
        'a fractional slot',
        programDataAccount({ authority: UPGRADE, slot: 1.5 }),
      ],
      [
        'a lower-cased authority',
        programDataAccount({
          authority: UPGRADE.toLowerCase(),
          slot: 412345678,
        }),
      ],
      ['another owner', { ...programDataAccount(), owner: PROGRAM }],
    ])(
      'given ProgramData %s > then program_data_unreadable, without a halt',
      async (_label, programData) => {
        const result = await new SolanaChainProbe(
          fakeRpc({ programData }),
        ).check(TARGET);
        expect(result.reasons).toEqual(['program_data_unreadable']);
        expect(result.haltCauses).toEqual([]);
      },
    );

    it('given a programData address that is not the derived ProgramData PDA > then program_data_unreadable', async () => {
      const result = await new SolanaChainProbe(
        fakeRpc({ program: programAccount({}, OTHER_VAULT) }),
      ).check(TARGET);
      expect(result.reasons).toEqual(['program_data_unreadable']);
    });

    it('given a ProgramData RPC failure > then rpc_unavailable', async () => {
      const result = await new SolanaChainProbe(
        fakeRpc({ programData: rpcDown() }),
      ).check(TARGET);
      expect(result.reasons).toContain('rpc_unavailable');
      expect(result.haltCauses).toEqual([]);
    });
  });

  describe('one claim key per vault (§7.7)', () => {
    it.each([
      ['no vault', [], 'none'],
      [
        'only a foreign vault',
        [{ pubkey: OTHER_VAULT, data: vaultData() }],
        OTHER_VAULT,
      ],
      [
        'the vault and a foreign vault sharing the key',
        [
          { pubkey: VAULT, data: vaultData() },
          { pubkey: OTHER_VAULT, data: vaultData() },
        ],
        [OTHER_VAULT, VAULT].sort().join(','),
      ],
    ])(
      'given %s > then incomplete and a halt cause',
      async (_label, accounts, keyed) => {
        const result = await new SolanaChainProbe(
          fakeRpc({ accounts: accounts as SolanaProgramAccount[] }),
        ).check(TARGET);
        expect(result.reasons).toEqual(['claim_key_not_single_vault']);
        expect(result.haltCauses).toEqual([
          {
            reason: 'claim_key_not_single_vault',
            key: `claim_key_not_single_vault:${keyed}`,
            evidence: {
              vault: VAULT,
              matched: (accounts as SolanaProgramAccount[])
                .map((a) => a.pubkey)
                .sort(),
            },
          },
        ]);
      },
    );

    it('given a getProgramAccounts failure > then incomplete until the next good check, never halted', async () => {
      const result = await new SolanaChainProbe(
        fakeRpc({ accounts: rpcDown() }),
      ).check(TARGET);
      expect(result).toEqual({ reasons: ['rpc_unavailable'], haltCauses: [] });
    });
  });

  describe('key separation (§7.7)', () => {
    it.each([
      [
        'fee payer is the vault admin',
        { admin: FEE_PAYER },
        {},
        ['fee_payer=admin'],
      ],
      [
        'claim authority is the guardian',
        { guardian: CLAIM },
        {},
        ['claim_authority=guardian'],
      ],
      [
        'claim authority is the pending admin',
        { pending: CLAIM },
        {},
        ['claim_authority=pending_admin'],
      ],
      [
        'fee payer is the upgrade authority',
        {},
        { upgradeAuthority: FEE_PAYER },
        ['fee_payer=upgrade_authority'],
      ],
      [
        'fee payer is the onchain guardian',
        {},
        { feePayer: GUARDIAN },
        ['fee_payer=guardian'],
      ],
    ])(
      'given the %s > then incomplete and a halt cause',
      async (_label, roles, targetOverride, collisions) => {
        const target = { ...TARGET, ...targetOverride };
        const upgrade = target.upgradeAuthority;
        const result = await new SolanaChainProbe(
          fakeRpc({
            accounts: [{ pubkey: VAULT, data: vaultData(roles) }],
            programData: programDataAccount({
              authority: upgrade,
              slot: 412345678,
            }),
          }),
        ).check(target);

        expect(result.reasons).toEqual(['key_separation']);
        expect(result.haltCauses).toEqual([
          {
            reason: 'key_separation',
            key: `key_separation:${collisions.join(',')}`,
            evidence: { vault: VAULT, collisions },
          },
        ]);
      },
    );

    it('given a default pending_admin > then it is ignored, not compared as a role', async () => {
      const result = await new SolanaChainProbe(fakeRpc()).check({
        ...TARGET,
        feePayer: '11111111111111111111111111111111',
      });
      expect(result.reasons).toEqual([]);
    });

    it('given the fee payer is the claim authority > then that is allowed (§3.3.2)', async () => {
      const result = await new SolanaChainProbe(fakeRpc()).check({
        ...TARGET,
        feePayer: CLAIM,
      });
      expect(result.reasons).toEqual([]);
    });

    it('given the vault bytes are not a Vault > then vault_layout_invalid', async () => {
      const broken = Buffer.from(vaultData());
      broken[0] ^= 1;
      const result = await new SolanaChainProbe(
        fakeRpc({ accounts: [{ pubkey: VAULT, data: broken }] }),
      ).check(TARGET);
      expect(result.reasons).toEqual(['vault_layout_invalid']);
      expect(result.haltCauses).toEqual([]);
    });
  });
});
