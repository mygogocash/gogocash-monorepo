import axios from 'axios';
import {
  classifyInvolveTrackingHop,
  isInvolveTrackingUrl,
  mapPool,
  probeInvolveTrackingHop,
  remapIdsFromHopUrl,
  trackingHopPersistFields,
} from './involve-tracking-hop';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('classifyInvolveTrackingHop', () => {
  it('classifyInvolveTrackingHop > given Involve pause title on 200 > then paused_interstitial', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 200,
        body: '<html><head><title>Double A Thailand is not available - Special Offer for You!</title></head></html>',
      }),
    ).toBe('paused_interstitial');
  });

  it('classifyInvolveTrackingHop > given 302 off Involve onto a merchant host > then merchant', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 302,
        location: 'https://s.shopee.co.th/a?utm_source=InvolveAsia',
      }),
    ).toBe('merchant');
  });

  it('classifyInvolveTrackingHop > given 302 with previous_offer_id on Involve > then identity_remap', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 302,
        location:
          'https://invl.app/aff_c?offer_id=103949&previous_offer_id=103062',
      }),
    ).toBe('identity_remap');
  });

  it('classifyInvolveTrackingHop > given 302 that stays on Involve without remap > then unknown', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 302,
        location: 'https://invl.me/aff_m?offer_id=103949',
      }),
    ).toBe('unknown');
  });

  it('classifyInvolveTrackingHop > given 200 without the pause title > then unknown', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 200,
        body: '<html><title>Involve Asia</title><p>Loading</p></html>',
      }),
    ).toBe('unknown');
  });

  it('classifyInvolveTrackingHop > given a 5xx > then unknown', () => {
    expect(
      classifyInvolveTrackingHop({
        status: 502,
        body: 'Double A Thailand is not available - Special Offer for You!',
      }),
    ).toBe('unknown');
  });
});

describe('isInvolveTrackingUrl', () => {
  it('isInvolveTrackingUrl > given invl.me > then true', () => {
    expect(
      isInvolveTrackingUrl(
        'https://invl.me/aff_m?offer_id=102163&aff_id=23854',
      ),
    ).toBe(true);
  });

  it('isInvolveTrackingUrl > given a merchant host > then false', () => {
    expect(isInvolveTrackingUrl('https://www.trip.com/index')).toBe(false);
  });
});

describe('remapIdsFromHopUrl', () => {
  it('remapIdsFromHopUrl > given previous_offer_id > then parses both ids', () => {
    expect(
      remapIdsFromHopUrl(
        'https://invl.app/aff_c?offer_id=103949&previous_offer_id=103062',
      ),
    ).toEqual({ previous: 103062, next: 103949 });
  });
});

describe('probeInvolveTrackingHop', () => {
  beforeEach(() => {
    mockedAxios.get = jest.fn();
  });

  it('probeInvolveTrackingHop > given a non-Involve host > then does not GET', async () => {
    const obs = await probeInvolveTrackingHop('https://www.trip.com/index');
    expect(mockedAxios.get).not.toHaveBeenCalled();
    expect(obs).toEqual(
      expect.objectContaining({ class: 'unknown', error: 'not_involve_host' }),
    );
  });

  it('probeInvolveTrackingHop > given Involve pause 200 > then paused_interstitial', async () => {
    mockedAxios.get.mockResolvedValue({
      status: 200,
      headers: {},
      data: '<title>Double A Thailand is not available - Special Offer for You!</title>',
    });
    const obs = await probeInvolveTrackingHop(
      'https://invl.me/aff_m?offer_id=102163',
    );
    expect(obs.class).toBe('paused_interstitial');
    expect(trackingHopPersistFields(obs).tracking_hop_class).toBe(
      'paused_interstitial',
    );
  });
});

describe('mapPool', () => {
  it('mapPool > given concurrency smaller than the list > then maps every item once', async () => {
    const seen: number[] = [];
    const out = await mapPool([1, 2, 3, 4, 5], 2, async (n) => {
      seen.push(n);
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });
});
