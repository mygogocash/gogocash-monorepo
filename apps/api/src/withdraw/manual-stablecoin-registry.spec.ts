import {
  configuredManualPayoutChains,
  resolveManualPayoutChain,
} from './manual-stablecoin-registry';

describe('resolveManualPayoutChain', () => {
  const env = {
    CHAIN_ID_WITHDRAW_CELO: '42220',
    CHAIN_ID_WITHDRAW_POLYGON: '137',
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
        CHAIN_ID_WITHDRAW_CELO: 'not-a-number',
      } as NodeJS.ProcessEnv),
    ).toBeNull();
  });
});

describe('configuredManualPayoutChains', () => {
  it('lists only chains that are both allowlisted and env-configured', () => {
    const chains = configuredManualPayoutChains({
      CHAIN_ID_WITHDRAW_CELO: '42220',
    } as NodeJS.ProcessEnv);
    expect(chains.map((c) => c.chain)).toEqual(['CELO']);
  });
});
