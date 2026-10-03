import { Logger } from '@nestjs/common';
import type { Model } from 'mongoose';

import { decodeStrictBase58, encodeBase58 } from './solana-base58';
import type { SolanaHaltLatchService } from './solana-halt-latch.service';
import { ed25519PublicKeyFromSeed } from './solana-keys';
import {
  describeSolanaRailBoot,
  SOLANA_RAIL_RECHECK_MS,
  SolanaRailStatusService,
} from './solana-rail-status.service';
import type { SolanaParsedAccount, SolanaRpc } from './solana-rpc.client';
import type { SolanaRailState } from './schemas/solana-rail-state.schema';

const RPC_URL = 'https://rpc.example.invalid/key-abc123';
const LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
const PROGRAM = 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje';
const PROGRAM_DATA = '5TKnZEGM435amgcnJX53LoPoiTsYA3yxUMFmd6UvLF7g';
const VAULT = '4CyfLznBBXqSvKhsLTXgRiqHX5NoxeAe7eaMjfKVsWNG';
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const VAULT_V1 = Buffer.from(
  'd308e82b0298757701fe01063b442cb3912157f13a933d0134282d032b5ffecd01a2dbf1b7790608df002ea7ad9e88ce36000f85568c63289a49ddb5ad5c2e62d1ef6ee076f8cf409e6538c6bb1f73e0018299d2baa571fb466bbc997d040e1dfcef3a49b10e363542b95c2a0000000000000000000000000000000000000000000000000000000000000000c659a02bdcd91d24d2608551c37a158ca8fe04fde0365b347de421756e22f2b70a955ff259cacd683426a5247f00cc6d836abe6e88a776cf86397852dbd90c04404b4c0000000000002d310100000000f850000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000',
  'hex',
);

function keypair(fill: number) {
  const seed = Buffer.alloc(32, fill);
  const publicKey = Buffer.from(ed25519PublicKeyFromSeed(seed));
  return {
    pubkey: encodeBase58(publicKey),
    json: JSON.stringify([...seed, ...publicKey]),
  };
}
const CLAIM = keypair(1);
const FEE_PAYER = keypair(2);
const UPGRADE = keypair(3);

function railEnv(
  overrides: Record<string, string | undefined> = {},
): NodeJS.ProcessEnv {
  return {
    RAILWAY_ENVIRONMENT_NAME: 'preview',
    CRON_ENABLED: 'false',
    SOLANA_WITHDRAW_ENABLED: 'true',
    SOLANA_CLUSTER: 'devnet',
    SOLANA_PROGRAM_ID: PROGRAM,
    SOLANA_USDC_MINT: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
    SOLANA_CLAIM_AUTHORITY_PUBKEY: CLAIM.pubkey,
    SOLANA_FEE_PAYER_PUBKEY: FEE_PAYER.pubkey,
    SOLANA_SIWS_DOMAIN: 'app-staging.gogocash.co',
    SOLANA_SIWS_URI: 'https://app-staging.gogocash.co',
    SOLANA_PROGRAM_UPGRADE_AUTHORITY: UPGRADE.pubkey,
    SOLANA_PROGRAM_DEPLOY_SLOT: '412345678',
    SOLANA_RPC_URL: RPC_URL,
    SOLANA_RPC_PROVIDER_LABEL: 'helius-devnet',
    SOLANA_WITHDRAW_FEE_FLOOR_MINOR: '500',
    SOLANA_WITHDRAW_ATA_FEE_MINOR: '700',
    SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: '10000000',
    SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS: '50000000',
    ...overrides,
  };
}

interface Chain {
  program?: SolanaParsedAccount | null;
  authority?: string | null;
}

function healthyRpc(chain: Chain = {}) {
  const program: SolanaParsedAccount | null =
    chain.program === undefined
      ? {
          executable: true,
          owner: LOADER,
          parsed: {
            program: 'bpf-upgradeable-loader',
            type: 'program',
            info: { programData: PROGRAM_DATA },
          },
        }
      : chain.program;
  const vault = Buffer.from(VAULT_V1);
  vault.set(decodeStrictBase58(CLAIM.pubkey, 32)!, 172);
  return {
    getGenesisHash: jest.fn(async () => DEVNET_GENESIS),
    getParsedAccountInfo: jest.fn(async (address: string) =>
      address === PROGRAM
        ? program
        : {
            executable: false,
            owner: LOADER,
            parsed: {
              program: 'bpf-upgradeable-loader',
              type: 'programData',
              info: {
                authority:
                  chain.authority === undefined
                    ? UPGRADE.pubkey
                    : chain.authority,
                slot: 412345678,
              },
            },
          },
    ),
    getProgramAccounts: jest.fn(async () => [{ pubkey: VAULT, data: vault }]),
  };
}

function harness(
  env: NodeJS.ProcessEnv,
  rpc: SolanaRpc | (() => never) = healthyRpc(),
  options: { marker?: unknown } = {},
) {
  const findOne = jest.fn(() => ({
    lean: () => ({ exec: async () => options.marker ?? null }),
  }));
  const model = { findOne };
  const latch = {
    recordCause: jest.fn(async () => ({ recorded: true, first: true })),
  };
  const rpcFactory = jest.fn((url: string) => {
    void url;
    if (typeof rpc === 'function') return rpc();
    return rpc;
  });
  const service = new SolanaRailStatusService(
    model as unknown as Model<SolanaRailState>,
    latch as unknown as SolanaHaltLatchService,
    rpcFactory,
    env,
  );
  return { service, model, latch, rpcFactory };
}

describe('describeSolanaRailBoot', () => {
  it('renders the exact §7.7 boot line, values never included', () => {
    expect(
      describeSolanaRailBoot({
        railOn: true,
        cluster: 'devnet',
        envGuardOk: true,
        incomplete: 0,
        signer: 'present',
        senderOn: true,
      }),
    ).toBe(
      'solana-withdraw rail=on cluster=devnet env_guard=ok config=complete signer=present sender=on',
    );
    expect(
      describeSolanaRailBoot({
        railOn: false,
        cluster: 'none',
        envGuardOk: false,
        incomplete: 16,
        signer: 'mismatch',
        senderOn: false,
      }),
    ).toBe(
      'solana-withdraw rail=off cluster=none env_guard=blocked config=incomplete(16) signer=mismatch sender=off',
    );
  });
});

describe('SolanaRailStatusService', () => {
  let logSpy: jest.SpyInstance;
  let intervalSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    intervalSpy = jest.spyOn(global, 'setInterval');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const loggedLines = () =>
    logSpy.mock.calls.map((call: unknown[]) => String(call[0]));

  describe('rail off (no SOLANA_* env)', () => {
    it('logs rail=off, does not throw, and touches neither the RPC, the database nor a timer', async () => {
      const h = harness({});

      await h.service.onApplicationBootstrap();

      expect(logSpy).toHaveBeenCalledWith(
        'solana-withdraw rail=off cluster=none env_guard=blocked config=incomplete(16) signer=absent sender=off',
        'Bootstrap',
      );
      expect(h.rpcFactory).not.toHaveBeenCalled();
      expect(h.model.findOne).not.toHaveBeenCalled();
      expect(intervalSpy).not.toHaveBeenCalled();
    });

    it('with a complete config but the master off > still no network, and the line says what would apply', async () => {
      const h = harness(railEnv({ SOLANA_WITHDRAW_ENABLED: undefined }));
      await h.service.onApplicationBootstrap();

      expect(loggedLines()).toContain(
        'solana-withdraw rail=off cluster=devnet env_guard=ok config=complete signer=absent sender=off',
      );
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('on production > never reads the deployment marker, so env_guard reads blocked even when the marker would match', async () => {
      const h = harness(
        railEnv({
          SOLANA_WITHDRAW_ENABLED: undefined,
          RAILWAY_ENVIRONMENT_NAME: 'production',
          SOLANA_CLUSTER: 'mainnet',
          SOLANA_WITHDRAW_PILOT_APPROVED: 'true',
        }),
        healthyRpc(),
        {
          marker: {
            _id: 'deployment_identity',
            cluster: 'mainnet',
            genesis_hash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
            program_id: PROGRAM,
            vault: VAULT,
          },
        },
      );
      await h.service.onApplicationBootstrap();

      expect(loggedLines().join('\n')).toMatch(
        /^solana-withdraw rail=off cluster=mainnet env_guard=blocked /m,
      );
      expect(h.model.findOne).not.toHaveBeenCalled();
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('names an unrecognised cluster as invalid, never echoing it', async () => {
      const h = harness({ SOLANA_CLUSTER: 'Devnet-prod' });
      await h.service.onApplicationBootstrap();
      expect(loggedLines().join('\n')).toContain('cluster=invalid');
      expect(loggedLines().join('\n')).not.toContain('Devnet-prod');
    });
  });

  describe('rail on', () => {
    it('given a healthy preview deployment > then config=complete, the URL is used and never logged', async () => {
      const h = harness(railEnv());

      await expect(h.service.bootAudit()).resolves.toBe(
        'solana-withdraw rail=on cluster=devnet env_guard=ok config=complete signer=absent sender=off',
      );
      expect(h.rpcFactory).toHaveBeenCalledWith(RPC_URL);
      expect(h.service.current()?.incomplete).toEqual([]);
      expect(loggedLines().join('\n')).not.toContain('rpc.example');
      expect(h.model.findOne).not.toHaveBeenCalled();
    });

    it('given the v0 placeholder program (no account) > then incomplete, and nothing halts', async () => {
      const h = harness(railEnv(), healthyRpc({ program: null }));

      await expect(h.service.bootAudit()).resolves.toContain(
        'config=incomplete(1)',
      );
      expect(h.service.current()?.incomplete).toEqual([
        'program_not_executable',
      ]);
      expect(h.latch.recordCause).not.toHaveBeenCalled();
    });

    it('given a ProgramData pin mismatch > then incomplete and the config-pin check sets the latch', async () => {
      const other = keypair(9).pubkey;
      const h = harness(railEnv(), healthyRpc({ authority: other }));

      await h.service.refresh();

      expect(h.service.current()?.incomplete).toEqual([
        'program_upgrade_authority_mismatch',
      ]);
      expect(h.latch.recordCause).toHaveBeenCalledWith({
        reason: 'program_pin_mismatch',
        key: `program_pin_mismatch:${other}:412345678`,
        evidence: expect.objectContaining({
          observed_upgrade_authority: other,
        }),
        setBy: 'config_pin_check',
      });
    });

    it('given the latch write fails > then the check still completes, incomplete', async () => {
      const h = harness(railEnv(), healthyRpc({ authority: null }));
      h.latch.recordCause.mockRejectedValueOnce(new Error('not primary'));

      const snapshot = await h.service.refresh();
      expect(snapshot.incomplete).toEqual([
        'program_upgrade_authority_mismatch',
      ]);
    });

    it('given a blocked environment > then env_guard=blocked, incomplete, and no RPC call at all', async () => {
      const h = harness(railEnv({ RAILWAY_ENVIRONMENT_NAME: 'staging' }));

      await expect(h.service.bootAudit()).resolves.toBe(
        'solana-withdraw rail=on cluster=devnet env_guard=blocked config=incomplete(1) signer=absent sender=off',
      );
      expect(h.service.current()?.incomplete).toEqual([
        'environment_attestation',
      ]);
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('given production > then the deployment marker is read and, with no mainnet id in v0, blocks', async () => {
      const h = harness(
        railEnv({
          RAILWAY_ENVIRONMENT_NAME: 'production',
          SOLANA_CLUSTER: 'mainnet',
          SOLANA_USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          SOLANA_SIWS_DOMAIN: 'app.gogocash.co',
          SOLANA_SIWS_URI: 'https://app.gogocash.co',
          SOLANA_WITHDRAW_PILOT_APPROVED: 'true',
        }),
        healthyRpc(),
        {
          marker: {
            _id: 'deployment_identity',
            cluster: 'mainnet',
            genesis_hash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
            program_id: PROGRAM,
            vault: VAULT,
          },
        },
      );

      const snapshot = await h.service.refresh();

      expect(h.model.findOne).toHaveBeenCalledWith({
        _id: 'deployment_identity',
      });
      expect(snapshot.attestation).toEqual({
        ok: false,
        environment: 'production',
        reason: 'deployment_identity_mismatch',
      });
      expect(snapshot.incomplete).toEqual([
        'SOLANA_PROGRAM_ID',
        'environment_attestation',
      ]);
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('given an unexpected failure inside the check > then it fails closed as incomplete', async () => {
      const h = harness(railEnv(), () => {
        throw new Error(`cannot build client for ${RPC_URL}`);
      });

      const snapshot = await h.service.refresh();
      expect(snapshot.incomplete).toEqual(['status_check_failed']);
      expect(loggedLines().join('\n')).not.toContain('rpc.example');
    });

    it('given the cron owner with matching keypairs > then signer=present and sender=on, unless settlements are paused', async () => {
      const owner = railEnv({
        CRON_ENABLED: 'true',
        SOLANA_CLAIM_AUTHORITY_KEYPAIR: CLAIM.json,
        SOLANA_FEE_PAYER_KEYPAIR: FEE_PAYER.json,
      });
      await expect(harness(owner).service.bootAudit()).resolves.toBe(
        'solana-withdraw rail=on cluster=devnet env_guard=ok config=complete signer=present sender=on',
      );
      await expect(
        harness({
          ...owner,
          WITHDRAWAL_SETTLEMENTS_ENABLED: 'false',
        }).service.bootAudit(),
      ).resolves.toContain('sender=off');
      await expect(
        harness({
          ...owner,
          SOLANA_WITHDRAW_SENDER_ENABLED: 'false',
        }).service.bootAudit(),
      ).resolves.toContain('sender=off');
    });

    it('re-checks every 60 s on an unref’d timer while on, and stops on shutdown', async () => {
      const h = harness(railEnv());
      await h.service.onApplicationBootstrap();

      expect(SOLANA_RAIL_RECHECK_MS).toBe(60_000);
      expect(intervalSpy).toHaveBeenCalledWith(
        expect.any(Function),
        SOLANA_RAIL_RECHECK_MS,
      );
      const timer = intervalSpy.mock.results[0].value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);

      const clearSpy = jest.spyOn(global, 'clearInterval');
      h.service.onModuleDestroy();
      expect(clearSpy).toHaveBeenCalledWith(timer);
    });

    it('ensureFresh reuses a check younger than 60 s and shares one in-flight check', async () => {
      let now = 1_000_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      const rpc = healthyRpc();
      const h = harness(railEnv(), rpc);

      await Promise.all([h.service.ensureFresh(), h.service.ensureFresh()]);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);

      now += SOLANA_RAIL_RECHECK_MS - 1;
      await h.service.ensureFresh();
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);

      now += 1;
      await h.service.ensureFresh();
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(2);
    });
  });

  /**
   * §9 table and §7.5: the watcher and the reconciler's reads gate on
   * "config complete, environment attestation, genesis", and
   * SOLANA_WITHDRAW_ENABLED does not stop them. Their snapshot therefore
   * runs the full check (the marker on production, the read-only chain
   * probe) even with the rail off, while the member gate and the boot line
   * keep the env-only answer: on production that never reads the marker
   * and always blocks, and on preview it never runs the chain probe.
   */
  describe('ensureFreshForObservation', () => {
    const masterOff = (overrides: Record<string, string | undefined> = {}) =>
      railEnv({ SOLANA_WITHDRAW_ENABLED: undefined, ...overrides });

    it('with the rail on > it is the shared ensureFresh snapshot', async () => {
      const rpc = healthyRpc();
      const h = harness(railEnv(), rpc);

      const shared = await h.service.ensureFresh();

      await expect(h.service.ensureFreshForObservation()).resolves.toBe(shared);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);
    });

    it('with no SOLANA_* env > the offline snapshot, with no RPC client and no database read', async () => {
      const h = harness({});

      const snapshot = await h.service.ensureFreshForObservation();

      expect(snapshot.attestation.ok).toBe(false);
      expect(snapshot.incomplete.length).toBeGreaterThan(0);
      expect(h.rpcFactory).not.toHaveBeenCalled();
      expect(h.model.findOne).not.toHaveBeenCalled();
    });

    it('with the rail off and a configured preview rail > the full check runs, and ensureFresh stays offline', async () => {
      const rpc = healthyRpc();
      const h = harness(masterOff(), rpc);

      const snapshot = await h.service.ensureFreshForObservation();

      expect(snapshot.attestation.ok).toBe(true);
      expect(snapshot.incomplete).toEqual([]);
      expect(h.rpcFactory).toHaveBeenCalledWith(RPC_URL);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);
      // Member routes and the boot line keep the zero-I/O offline snapshot.
      await h.service.ensureFresh();
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);
      expect(h.service.current()?.config.brakes.enabled).toBe(false);
    });

    it('with the rail off and a complete config > it runs the read-only chain probe, and the member snapshot stays the rail-off one', async () => {
      const rpc = healthyRpc();
      const h = harness(masterOff(), rpc);
      await h.service.onApplicationBootstrap();
      const memberSnapshot = h.service.current();

      const snapshot = await h.service.ensureFreshForObservation();

      expect(snapshot.attestation.ok).toBe(true);
      expect(snapshot.incomplete).toEqual([]);
      expect(h.rpcFactory).toHaveBeenCalledWith(RPC_URL);
      expect(rpc.getParsedAccountInfo).toHaveBeenCalledWith(PROGRAM);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);
      expect(h.service.current()).toBe(memberSnapshot);
      expect(intervalSpy).not.toHaveBeenCalled();
    });

    it('with the rail off and the v0 placeholder program > incomplete (the chain probe is not skipped), so the observation loops hold', async () => {
      const h = harness(masterOff(), healthyRpc({ program: null }));
      const snapshot = await h.service.ensureFreshForObservation();
      expect(snapshot.incomplete).toEqual(['program_not_executable']);
    });

    it('with the rail off and a ProgramData pin mismatch > incomplete, and the config-pin check still sets the latch', async () => {
      const other = keypair(9).pubkey;
      const h = harness(masterOff(), healthyRpc({ authority: other }));

      const snapshot = await h.service.ensureFreshForObservation();

      expect(snapshot.incomplete).toEqual([
        'program_upgrade_authority_mismatch',
      ]);
      expect(h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'program_pin_mismatch',
          setBy: 'config_pin_check',
        }),
      );
    });

    it('on production with the rail off > the deployment marker is read instead of assumed missing', async () => {
      const h = harness(
        masterOff({
          RAILWAY_ENVIRONMENT_NAME: 'production',
          SOLANA_CLUSTER: 'mainnet',
          SOLANA_USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          SOLANA_SIWS_DOMAIN: 'app.gogocash.co',
          SOLANA_SIWS_URI: 'https://app.gogocash.co',
          SOLANA_WITHDRAW_PILOT_APPROVED: 'true',
        }),
        healthyRpc(),
        {
          marker: {
            _id: 'deployment_identity',
            cluster: 'mainnet',
            genesis_hash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
            program_id: PROGRAM,
            vault: VAULT,
          },
        },
      );

      const snapshot = await h.service.ensureFreshForObservation();

      expect(h.model.findOne).toHaveBeenCalledWith({
        _id: 'deployment_identity',
      });
      // v0 has no mainnet program id, so the marker cannot match; the point
      // is that it was compared, not taken as missing.
      expect(snapshot.attestation.reason).toBe('deployment_identity_mismatch');
    });

    it('on production with the rail off and no program id > the marker is read, but no RPC client is built for an unattested environment', async () => {
      const h = harness(
        masterOff({
          RAILWAY_ENVIRONMENT_NAME: 'production',
          SOLANA_CLUSTER: 'mainnet',
          SOLANA_USDC_MINT: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
          SOLANA_PROGRAM_ID: undefined,
          SOLANA_SIWS_DOMAIN: 'app.gogocash.co',
          SOLANA_SIWS_URI: 'https://app.gogocash.co',
          SOLANA_WITHDRAW_PILOT_APPROVED: 'true',
        }),
      );

      // v0 has no mainnet program id, so the env alone is incomplete and
      // attestation cannot pass; the full path with a published id is
      // covered in solana-watcher.service.spec.ts.
      const snapshot = await h.service.ensureFreshForObservation();
      expect(snapshot.incomplete).toContain('SOLANA_PROGRAM_ID');
      expect(snapshot.attestation.ok).toBe(false);
      expect(h.model.findOne).toHaveBeenCalledWith({
        _id: 'deployment_identity',
      });
      expect(h.rpcFactory).not.toHaveBeenCalled();
    });

    it('reuses a check younger than maxAge and shares one in-flight check', async () => {
      let now = 1_000_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      const rpc = healthyRpc();
      const h = harness(masterOff(), rpc);

      await Promise.all([
        h.service.ensureFreshForObservation(120_000),
        h.service.ensureFreshForObservation(120_000),
      ]);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);

      now += 119_999;
      await h.service.ensureFreshForObservation(120_000);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);

      now += 1;
      await h.service.ensureFreshForObservation(120_000);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(2);
    });

    it('with the rail off > by default reuses a check younger than 60 s', async () => {
      let now = 1_000_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      const rpc = healthyRpc();
      const h = harness(masterOff(), rpc);

      await Promise.all([
        h.service.ensureFreshForObservation(),
        h.service.ensureFreshForObservation(),
      ]);
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);

      now += SOLANA_RAIL_RECHECK_MS - 1;
      await h.service.ensureFreshForObservation();
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(1);

      now += 1;
      await h.service.ensureFreshForObservation();
      expect(rpc.getProgramAccounts).toHaveBeenCalledTimes(2);
    });
  });
});
