/**
 * Guards deliberate duplication between @gogocash/contracts sponsor module and
 * the API runtime copy. Drift here would let admin validate one status machine
 * while /go + CPA ingest enforce another — a money-path bug for billable rows.
 */
import * as contracts from '../../../../packages/contracts/src/index';
import * as apiContract from './sponsor.contract';

describe('sponsor contract parity', () => {
  it('agrees on entity constants', () => {
    expect(contracts.SPONSOR_ENTITY_REG).toBe(apiContract.SPONSOR_ENTITY_REG);
    expect(contracts.SPONSOR_ENTITY_LEGAL_NAME).toBe(
      apiContract.SPONSOR_ENTITY_LEGAL_NAME,
    );
    expect(contracts.DEFAULT_SPONSOR_ATTR_WINDOW_DAYS).toBe(
      apiContract.DEFAULT_SPONSOR_ATTR_WINDOW_DAYS,
    );
  });

  it('agrees on enum vocabularies', () => {
    expect([...contracts.SPONSOR_ACCOUNT_STATUSES]).toEqual([
      ...apiContract.SPONSOR_ACCOUNT_STATUSES,
    ]);
    expect([...contracts.SPONSOR_CAMPAIGN_STATUSES]).toEqual([
      ...apiContract.SPONSOR_CAMPAIGN_STATUSES,
    ]);
    expect([...contracts.SPONSORED_MISSION_STATUSES]).toEqual([
      ...apiContract.SPONSORED_MISSION_STATUSES,
    ]);
    expect([...contracts.SPONSOR_INVOICE_STATUSES]).toEqual([
      ...apiContract.SPONSOR_INVOICE_STATUSES,
    ]);
    expect([...contracts.ATTRIBUTION_EVENT_TYPES]).toEqual([
      ...apiContract.ATTRIBUTION_EVENT_TYPES,
    ]);
    expect([...contracts.ECOM_ATTRIBUTION_EVENT_TYPES]).toEqual([
      ...apiContract.ECOM_ATTRIBUTION_EVENT_TYPES,
    ]);
    expect([...contracts.SAAS_ATTRIBUTION_EVENT_TYPES]).toEqual([
      ...apiContract.SAAS_ATTRIBUTION_EVENT_TYPES,
    ]);
    const ecomType: apiContract.EcomAttributionEventType = 'confirm';
    expect(ecomType).toBe('confirm');
    const saasType: apiContract.SaasAttributionEventType = 'activated';
    expect(saasType).toBe('activated');
  });

  it('agrees on live gate + wallet status mapping', () => {
    expect(() =>
      contracts.assertMissionLiveGate({
        campaignSlotPaid: false,
        slotExceptionUnpaidLive: false,
      }),
    ).toThrow(contracts.SponsorLiveGateError);
    expect(() =>
      apiContract.assertMissionLiveGate({
        campaignSlotPaid: false,
        slotExceptionUnpaidLive: false,
      }),
    ).toThrow(apiContract.SponsorLiveGateError);

    expect(() =>
      contracts.assertSponsoredBadgeGate({ sponsoredBadgeRequired: false }),
    ).toThrow(contracts.SponsorBadgeGateError);
    expect(() =>
      apiContract.assertSponsoredBadgeGate({ sponsoredBadgeRequired: false }),
    ).toThrow(apiContract.SponsorBadgeGateError);

    expect(contracts.mapWalletStatusToAttributionType('approved')).toBe(
      apiContract.mapWalletStatusToAttributionType('approved'),
    );
    expect(contracts.mapWalletStatusToAttributionType('pending')).toBe(
      apiContract.mapWalletStatusToAttributionType('pending'),
    );
    expect(
      contracts.isEcomAttributionBillable({
        type: 'confirm',
        clickJoinedWithinWindow: true,
      }),
    ).toBe(
      apiContract.isEcomAttributionBillable({
        type: 'confirm',
        clickJoinedWithinWindow: true,
      }),
    );
    expect(
      contracts.isSaasAttributionBillable({
        type: 'activated',
        signatureValid: true,
        clickJoinedWithinWindow: true,
      }),
    ).toBe(
      apiContract.isSaasAttributionBillable({
        type: 'activated',
        signatureValid: true,
        clickJoinedWithinWindow: true,
      }),
    );
    expect(contracts.saasEventRequiresSy7('trial_started')).toBe(
      apiContract.saasEventRequiresSy7('trial_started'),
    );
    expect(contracts.saasEventRequiresSy7('activated')).toBe(
      apiContract.saasEventRequiresSy7('activated'),
    );
  });

  it('agrees on thb/satang helpers', () => {
    expect(contracts.thbToSatang(12.34)).toBe(apiContract.thbToSatang(12.34));
    // 1.15 x 100 is 114.99999999999999 in binary: a copy without the float
    // guard gives 114 here while the API copy gives 115, so the copies drift.
    for (const thb of [12.349, 6.37, 0.1 + 0.2, 99.999, 1.15]) {
      expect({ thb, satang: contracts.thbToSatang(thb) }).toEqual({
        thb,
        satang: apiContract.thbToSatang(thb),
      });
    }
    expect(contracts.satangToThb(1234)).toBe(apiContract.satangToThb(1234));
  });
});
