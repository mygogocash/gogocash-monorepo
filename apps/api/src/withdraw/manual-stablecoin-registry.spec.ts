import {
  configuredManualPayoutChains,
  resolveManualPayoutChain,
} from './manual-stablecoin-registry';
import { resolveWithdrawChainConfig } from './withdraw-chain';

// #1911: intake treated a chain as usable when CHAIN_ID_WITHDRAW_<CHAIN>
// parsed, while settlement additionally demanded RPC_URL_<CHAIN> and a valid
// CONTRACT_WITHDRAW_ADDRESS_<CHAIN> or threw 503. Because the chain ids are set
// in production for every chain, a member could reserve a balance on a chain
// the operator can never settle — the reservation then sits pending and the
// funds stay locked with no self-healing path.
const CONTRACT = '0x1111111111111111111111111111111111111111';

/** Everything the settlement gate needs, for one chain. */
function settleableChainEnv(
  chain: 'CELO' | 'POLYGON' | 'BNB',
  chainId: string,
): NodeJS.ProcessEnv {
  return {
    [`CHAIN_ID_WITHDRAW_${chain}`]: chainId,
    [`RPC_URL_${chain}`]: `https://rpc.example/${chain.toLowerCase()}`,
    [`CONTRACT_WITHDRAW_ADDRESS_${chain}`]: CONTRACT,
  } as NodeJS.ProcessEnv;
}

describe('resolveManualPayoutChain', () => {
  const env = {
    ...settleableChainEnv('CELO', '42220'),
    ...settleableChainEnv('POLYGON', '137'),
  } as NodeJS.ProcessEnv;

  it('resolves an allowlisted, env-configured chain with its currencies', () => {
    expect(resolveManualPayoutChain('CELO', env)).toEqual({
      chain: 'CELO',
      chainId: 42220,
      currencies: ['USDT', 'USDC', 'CUSD'],
    });
    expect(resolveManualPayoutChain(' polygon ', env)).toMatchObject({
      chain: 'POLYGON',
      chainId: 137,
    });
  });

  it('fails closed on an allowlisted chain whose chain id env is missing', () => {
    // BNB is allowlisted but has no CHAIN_ID_WITHDRAW_BNB in this env.
    expect(resolveManualPayoutChain('BNB', env)).toBeNull();
  });

  it('refuses chains outside the code-reviewed allowlist', () => {
    expect(resolveManualPayoutChain('ETHEREUM', env)).toBeNull();
    expect(resolveManualPayoutChain('', env)).toBeNull();
    expect(resolveManualPayoutChain(undefined, env)).toBeNull();
  });

  it('refuses a garbage chain id env value', () => {
    expect(
      resolveManualPayoutChain('CELO', {
        ...settleableChainEnv('CELO', 'not-a-number'),
      } as NodeJS.ProcessEnv),
    ).toBeNull();
  });

  it('refuses a chain whose RPC is missing, because settlement would 503 on it', () => {
    const noRpc = {
      CHAIN_ID_WITHDRAW_CELO: '42220',
      CONTRACT_WITHDRAW_ADDRESS_CELO: CONTRACT,
    } as NodeJS.ProcessEnv;
    expect(resolveManualPayoutChain('CELO', noRpc)).toBeNull();
  });

  it('refuses a chain whose payout contract is missing or malformed', () => {
    const noContract = {
      CHAIN_ID_WITHDRAW_POLYGON: '137',
      RPC_URL_POLYGON: 'https://rpc.example/polygon',
    } as NodeJS.ProcessEnv;
    expect(resolveManualPayoutChain('POLYGON', noContract)).toBeNull();

    const badContract = {
      ...settleableChainEnv('POLYGON', '137'),
      CONTRACT_WITHDRAW_ADDRESS_POLYGON: 'not-an-address',
    } as NodeJS.ProcessEnv;
    expect(resolveManualPayoutChain('POLYGON', badContract)).toBeNull();
  });

  it('matches the settlement gate exactly — nothing intake accepts can 503 later', () => {
    // Parity is the whole point: the two gates drifted because they asked
    // different questions. Any env where intake resolves must be one where
    // resolveWithdrawChainConfig also succeeds.
    const envs: NodeJS.ProcessEnv[] = [
      settleableChainEnv('CELO', '42220'),
      settleableChainEnv('POLYGON', '137'),
      settleableChainEnv('BNB', '56'),
      { CHAIN_ID_WITHDRAW_CELO: '42220' } as NodeJS.ProcessEnv,
      {
        CHAIN_ID_WITHDRAW_BNB: '56',
        RPC_URL_BNB: 'https://rpc.example/bnb',
      } as NodeJS.ProcessEnv,
    ];

    for (const candidateEnv of envs) {
      for (const chain of ['CELO', 'POLYGON', 'BNB']) {
        const resolved = resolveManualPayoutChain(chain, candidateEnv);
        if (!resolved) continue;
        expect(() =>
          resolveWithdrawChainConfig(resolved.chainId, candidateEnv),
        ).not.toThrow();
      }
    }
  });
});

describe('configuredManualPayoutChains', () => {
  it('lists only chains that are both allowlisted and fully settleable', () => {
    const chains = configuredManualPayoutChains(
      settleableChainEnv('CELO', '42220'),
    );
    expect(chains.map((c) => c.chain)).toEqual(['CELO']);
  });

  it('omits a chain that has only a chain id, since it cannot be settled', () => {
    const chains = configuredManualPayoutChains({
      ...settleableChainEnv('CELO', '42220'),
      CHAIN_ID_WITHDRAW_BNB: '56',
    } as NodeJS.ProcessEnv);
    expect(chains.map((c) => c.chain)).toEqual(['CELO']);
  });
});
