import { ServiceUnavailableException } from '@nestjs/common';

import {
  ImpactAffiliateProvider,
  isImpactActiveContractGateOpen,
  isImpactCredentialsPresent,
  isImpactEnabled,
} from './impact.provider';

describe('ImpactAffiliateProvider', () => {
  const OLD = { ...process.env };

  afterEach(() => {
    process.env = { ...OLD };
  });

  it('reports source impact', () => {
    expect(new ImpactAffiliateProvider().source).toBe('impact');
  });

  describe('isImpactCredentialsPresent / gate / isEnabled', () => {
    it('requires Account SID and auth token', () => {
      delete process.env.IMPACT_ACCOUNT_SID;
      delete process.env.IMPACT_AUTH_TOKEN;
      expect(isImpactCredentialsPresent()).toBe(false);

      process.env.IMPACT_ACCOUNT_SID = 'IR123';
      process.env.IMPACT_AUTH_TOKEN = 'secret';
      expect(isImpactCredentialsPresent()).toBe(true);

      process.env.IMPACT_ACCOUNT_SID = '   ';
      expect(isImpactCredentialsPresent()).toBe(false);
    });

    it('Active-contract gate opens only on exact IMPACT_ACTIVE_CONTRACT_GATE=1', () => {
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;
      expect(isImpactActiveContractGateOpen()).toBe(false);

      process.env.IMPACT_ACTIVE_CONTRACT_GATE = 'true';
      expect(isImpactActiveContractGateOpen()).toBe(false);

      process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
      expect(isImpactActiveContractGateOpen()).toBe(true);
    });

    it('isEnabled requires credentials AND Active-contract gate', () => {
      const provider = new ImpactAffiliateProvider();

      process.env.IMPACT_ACCOUNT_SID = 'IR123';
      process.env.IMPACT_AUTH_TOKEN = 'secret';
      delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;
      expect(provider.isEnabled()).toBe(false);
      expect(isImpactEnabled()).toBe(false);

      process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';
      expect(provider.isEnabled()).toBe(true);
    });
  });

  it('syncOffers > gated closed > throws clear not-configured / no Active contract', async () => {
    const provider = new ImpactAffiliateProvider();
    delete process.env.IMPACT_ACCOUNT_SID;
    delete process.env.IMPACT_AUTH_TOKEN;
    delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;

    await expect(provider.syncOffers()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    await expect(provider.syncOffers()).rejects.toThrow(/not configured/i);
  });

  it('syncOffers > credentials without Active gate > throws Active-contract message', async () => {
    const provider = new ImpactAffiliateProvider();
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    delete process.env.IMPACT_ACTIVE_CONTRACT_GATE;

    await expect(provider.syncOffers()).rejects.toThrow(
      /Active Impact contract/i,
    );
  });

  it('syncOffers > gate open > returns upserted 0 without inventing rates', async () => {
    const provider = new ImpactAffiliateProvider();
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';

    await expect(provider.syncOffers()).resolves.toEqual({ upserted: 0 });
  });

  it('mintTrackingLink > always refuses until a real mint path exists', async () => {
    const provider = new ImpactAffiliateProvider();
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';

    await expect(
      provider.mintTrackingLink({
        userId: 'u1',
        offerId: 1,
        merchantId: 1,
      }),
    ).rejects.toThrow(/not implemented/i);
  });

  it('isTrustedTrackingLink > skeleton allowlist is empty', () => {
    const provider = new ImpactAffiliateProvider();
    expect(
      provider.isTrustedTrackingLink(
        'https://example.com/go',
        'https://example.com/campaign',
      ),
    ).toBe(false);
  });

  it('refreshOffer > gate open > returns null (no invented commissions)', async () => {
    const provider = new ImpactAffiliateProvider();
    process.env.IMPACT_ACCOUNT_SID = 'IR123';
    process.env.IMPACT_AUTH_TOKEN = 'secret';
    process.env.IMPACT_ACTIVE_CONTRACT_GATE = '1';

    await expect(provider.refreshOffer({ offer_id: 1 })).resolves.toBeNull();
  });
});
