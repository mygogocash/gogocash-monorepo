import { ACTIVE_OFFER_FILTER } from 'src/offer/active-offer-filter';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

const NOW = new Date('2026-09-27T22:00:00.000Z');

function link(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: id,
    source: 'involve',
    offer_id: Number(id.replace(/\D/g, '')) || 1,
    offer_name_display: 'Shopee',
    merchant_domains: ['shopee.co.th'],
    countries_iso: ['TH'],
    disabled: false,
    ...overrides,
  };
}

function offerModelWith(rows: Record<string, unknown>[]) {
  return {
    find: jest.fn().mockReturnValue({
      lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
    }),
    updateOne: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    }),
  };
}

function partner(source: string, refreshOffer: jest.Mock, enabled = true) {
  return { source, isEnabled: () => enabled, refreshOffer };
}

function registryWith(...partners: ReturnType<typeof partner>[]) {
  return {
    providerFor: (source: string) =>
      partners.find((p) => p.source === source) ?? null,
  };
}

function savedPatch(model: ReturnType<typeof offerModelWith>, id: string) {
  const call = model.updateOne.mock.calls.find(([filter]) => filter._id === id);
  return call?.[1].$set;
}

describe('MultiLinkRateRefreshService', () => {
  it('given a shop with two live links > then refreshes each link from its partner and saves the new rates', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    const refreshOffer = jest
      .fn()
      .mockResolvedValue({ commissions: [{ Commission: '1.2%' }] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    const report = await service.refreshAll(NOW);

    expect(refreshOffer).toHaveBeenCalledTimes(2);
    expect(savedPatch(model, 'cps-5031')).toMatchObject({
      commissions: [{ Commission: '1.2%' }],
      partner_last_synced_at: NOW,
      partner_last_sync_state: 'succeeded',
      partner_last_sync_error: null,
    });
    expect(report).toMatchObject({ brands: 1, links: 2, succeeded: 2 });
    expect(report.failed).toEqual([]);
  });

  it('loads only live partner links, by the same rule the shop list uses', async () => {
    const model = offerModelWith([]);
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith() as never,
    );

    await service.refreshAll(NOW);

    expect(model.find).toHaveBeenCalledWith({
      ...ACTIVE_OFFER_FILTER,
      source: { $in: ['involve', 'optimise', 'accesstrade'] },
    });
  });

  it('given a refresh succeeds > then never changes whether the link is shown', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(
        partner('involve', jest.fn().mockResolvedValue({ commissions: [] })),
      ) as never,
    );

    await service.refreshAll(NOW);

    expect(savedPatch(model, 'cps-5031')).not.toHaveProperty(
      'partner_availability',
    );
  });

  it('given a shop with only one live link > then leaves it to the monthly refresh', async () => {
    const model = offerModelWith([
      link('solo-1', {
        merchant_domains: ['solo.example'],
        offer_name_display: 'Solo',
      }),
      link('cps-5031'),
      link('kol-5030'),
    ]);
    const refreshOffer = jest.fn().mockResolvedValue({ commissions: [] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    const refreshed = refreshOffer.mock.calls.map(([offer]) => offer._id);
    expect(refreshed).not.toContain('solo-1');
    expect(savedPatch(model, 'solo-1')).toBeUndefined();
  });

  it('given the partner is not connected on this server > then records the failure without calling it', async () => {
    const model = offerModelWith([
      link('involve-1', {
        merchant_domains: ['lazada.co.th'],
        offer_name_display: 'Lazada',
      }),
      link('at-520', {
        source: 'accesstrade',
        merchant_domains: ['lazada.co.th'],
        offer_name_display: 'Lazada',
      }),
    ]);
    const accesstradeRefresh = jest.fn();
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(
        partner('involve', jest.fn().mockResolvedValue({ commissions: [] })),
        partner('accesstrade', accesstradeRefresh, false),
      ) as never,
    );

    const report = await service.refreshAll(NOW);

    expect(accesstradeRefresh).not.toHaveBeenCalled();
    expect(savedPatch(model, 'at-520')).toEqual({
      partner_last_sync_state: 'failed',
      partner_last_sync_error: 'provider_not_configured',
    });
    expect(report.failed).toEqual([
      expect.objectContaining({
        offerId: 'at-520',
        source: 'accesstrade',
        code: 'provider_not_configured',
      }),
    ]);
  });

  it('given the partner no longer lists the link > then records the failure and keeps the old rates', async () => {
    const model = offerModelWith([link('cps-5031'), link('new-5096')]);
    const refreshOffer = jest.fn(async (offer: { _id: string }) =>
      offer._id === 'new-5096' ? null : { commissions: [] },
    );
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    expect(savedPatch(model, 'new-5096')).toEqual({
      partner_last_sync_state: 'failed',
      partner_last_sync_error: 'provider_no_confirmed_commercial_data',
    });
  });

  it('given one partner call errors > then records it and still refreshes the other links', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    const refreshOffer = jest.fn(async (offer: { _id: string }) => {
      if (offer._id === 'cps-5031') throw new Error('socket hang up');
      return { commissions: [] };
    });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    const report = await service.refreshAll(NOW);

    expect(savedPatch(model, 'cps-5031')).toMatchObject({
      partner_last_sync_state: 'failed',
      partner_last_sync_error: 'provider_request_failed',
    });
    expect(savedPatch(model, 'kol-5030')).toMatchObject({
      partner_last_sync_state: 'succeeded',
    });
    expect(report).toMatchObject({ succeeded: 1 });
  });

  it('given a partner sends fields we never let a refresh change > then saves only rate fields', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    const refreshOffer = jest.fn().mockResolvedValue({
      commissions: [{ Commission: '1%' }],
      disabled: true,
      offer_name_display: 'Hijacked',
    });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    const patch = savedPatch(model, 'cps-5031');
    expect(patch).toHaveProperty('commissions');
    expect(patch).not.toHaveProperty('disabled');
    expect(patch).not.toHaveProperty('offer_name_display');
  });

  it('given saving one link fails > then reports it and still saves the others', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    model.updateOne = jest.fn((filter: { _id: string }) => ({
      exec:
        filter._id === 'cps-5031'
          ? jest.fn().mockRejectedValue(new Error('write conflict'))
          : jest.fn().mockResolvedValue({ matchedCount: 1 }),
    }));
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(
        partner('involve', jest.fn().mockResolvedValue({ commissions: [] })),
      ) as never,
    );

    const report = await service.refreshAll(NOW);

    expect(report.failed).toEqual([
      expect.objectContaining({ offerId: 'cps-5031', code: 'save_failed' }),
    ]);
    expect(model.updateOne).toHaveBeenCalledTimes(2);
  });

  it('given a link sits in two countries of one brand > then refreshes it once', async () => {
    const model = offerModelWith([
      link('a', { countries_iso: ['TH', 'SG'] }),
      link('b', { countries_iso: ['TH', 'SG'] }),
    ]);
    const refreshOffer = jest.fn().mockResolvedValue({ commissions: [] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    const report = await service.refreshAll(NOW);

    expect(refreshOffer).toHaveBeenCalledTimes(2);
    expect(report).toMatchObject({ brands: 2, links: 2 });
  });

  // #2881 gap 1 — the partner is asked to surface its transport errors, so an
  // outage is saved as provider_request_failed and only an answered "not
  // listed" is saved as provider_no_confirmed_commercial_data.
  it('asks each partner to report an outage as an error, not as a missing link', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    const refreshOffer = jest.fn().mockResolvedValue({ commissions: [] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    for (const [, options] of refreshOffer.mock.calls) {
      expect(options).toEqual(
        expect.objectContaining({ surfaceRequestErrors: true }),
      );
    }
  });

  // #2881 gap 2 — partner_last_synced_at means the last SUCCESS.
  it('given a refresh fails > then keeps the last successful sync time', async () => {
    const model = offerModelWith([link('cps-5031'), link('kol-5030')]);
    const refreshOffer = jest.fn(async (offer: { _id: string }) => {
      if (offer._id === 'cps-5031') throw new Error('socket hang up');
      return null;
    });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    expect(savedPatch(model, 'cps-5031')).not.toHaveProperty(
      'partner_last_synced_at',
    );
    expect(savedPatch(model, 'kol-5030')).not.toHaveProperty(
      'partner_last_synced_at',
    );
  });

  // #2881 gap 3 — a relinked Involve card keeps its catalogue offer_id, but the
  // live campaign is provider_offer_id; the rate lookup must use the live one.
  it('given a relinked Involve card > then looks its rates up by the live campaign id', async () => {
    const model = offerModelWith([
      link('cps-5031', { offer_id: 5031 }),
      link('relinked-4001', {
        offer_id: 4001,
        provider_offer_id: 7002,
        provider_merchant_id: 7003,
      }),
    ]);
    const refreshOffer = jest.fn().mockResolvedValue({ commissions: [] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('involve', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    const lookedUp = Object.fromEntries(
      refreshOffer.mock.calls.map(([offer]) => [offer._id, offer.offer_id]),
    );
    expect(lookedUp).toEqual({ 'cps-5031': 5031, 'relinked-4001': 7002 });
    // Still saved on the card itself.
    expect(savedPatch(model, 'relinked-4001')).toMatchObject({
      partner_last_sync_state: 'succeeded',
    });
  });

  it('given a non-Involve link with provider ids > then keeps its own offer_id', async () => {
    const model = offerModelWith([
      link('at-520', {
        source: 'accesstrade',
        offer_id: 520,
        provider_offer_id: 9999,
        provider_merchant_id: 9999,
      }),
      link('at-521', { source: 'accesstrade', offer_id: 521 }),
    ]);
    const refreshOffer = jest.fn().mockResolvedValue({ commissions: [] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('accesstrade', refreshOffer)) as never,
    );

    await service.refreshAll(NOW);

    expect(refreshOffer.mock.calls.map(([offer]) => offer.offer_id)).toEqual(
      expect.arrayContaining([520, 521]),
    );
  });

  // #2881 gap 6 — Optimise caps the whole account at 5 requests a minute, and
  // customer taps on every process share that budget. The job no longer paces
  // itself per process: each lookup is a background caller of the shared
  // Mongo gateway bucket, which waits and caps background use below the
  // customer share (see optimise-gateway-throttle.ts).
  it('given several Optimise links > then asks for each as a background lookup and never sleeps itself', async () => {
    const model = offerModelWith([
      link('opt-1', { source: 'optimise' }),
      link('opt-2', { source: 'optimise' }),
      link('opt-3', { source: 'optimise' }),
      link('inv-1'),
    ]);
    const optimiseRefresh = jest.fn().mockResolvedValue({ commissions: [] });
    const involveRefresh = jest.fn().mockResolvedValue({ commissions: [] });
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(
        partner('optimise', optimiseRefresh),
        partner('involve', involveRefresh),
      ) as never,
    );
    const timeout = jest.spyOn(global, 'setTimeout');

    await service.refreshAll(NOW);

    expect(optimiseRefresh).toHaveBeenCalledTimes(3);
    for (const [, options] of optimiseRefresh.mock.calls) {
      expect(options).toEqual({ surfaceRequestErrors: true, background: true });
    }
    expect(involveRefresh).toHaveBeenCalledWith(expect.anything(), {
      surfaceRequestErrors: true,
      background: true,
    });
    expect(timeout).not.toHaveBeenCalled();
    timeout.mockRestore();
  });

  it('given the shared gateway budget stays exhausted > then records the link as a request failure', async () => {
    const model = offerModelWith([
      link('opt-1', { source: 'optimise' }),
      link('opt-2', { source: 'optimise' }),
    ]);
    const optimiseRefresh = jest
      .fn()
      .mockRejectedValue(new Error('Bad Gateway Exception'));
    const service = new MultiLinkRateRefreshService(
      model as never,
      registryWith(partner('optimise', optimiseRefresh)) as never,
    );

    const report = await service.refreshAll(NOW);

    expect(report.failed.map((f) => f.code)).toEqual([
      'provider_request_failed',
      'provider_request_failed',
    ]);
  });
});
