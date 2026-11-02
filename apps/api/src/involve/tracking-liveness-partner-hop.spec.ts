import axios from 'axios';
import {
  mapPartnerHopToLiveness,
  probeTrackingLivenessHop,
  trackingLivenessSourceFilter,
} from './tracking-liveness-partner-hop';

jest.mock('axios');
const get = axios.get as jest.Mock;

describe('tracking-liveness partner hop (#4956)', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('lists Involve plus AccessTrade, Optimise and Impact in the catalog filter', () => {
    expect(trackingLivenessSourceFilter()).toEqual({
      source: {
        $in: ['involve', 'accesstrade', 'optimise', 'impact', null],
      },
    });
  });

  describe('mapPartnerHopToLiveness', () => {
    it('keeps merchant hops as merchant', () => {
      expect(
        mapPartnerHopToLiveness({
          class: 'merchant',
          status: 302,
          host: 'shop.example',
          error: null,
        }),
      ).toMatchObject({ class: 'merchant', host: 'shop.example' });
    });

    it('maps a soft-200 stay-on-partner answer to paused_interstitial', () => {
      expect(
        mapPartnerHopToLiveness({
          class: 'unknown',
          status: 200,
          host: null,
          error: null,
        }),
      ).toMatchObject({ class: 'paused_interstitial', status: 200 });
    });

    it('maps a stay-on-network redirect to paused_interstitial', () => {
      expect(
        mapPartnerHopToLiveness({
          class: 'unknown',
          status: 302,
          host: 'omgt1.com',
          error: null,
        }),
      ).toMatchObject({
        class: 'paused_interstitial',
        host: 'omgt1.com',
      });
    });

    it('keeps probe failures as unknown so they do not auto-hide', () => {
      expect(
        mapPartnerHopToLiveness({
          class: 'unknown',
          status: null,
          host: null,
          error: 'timeout',
        }),
      ).toMatchObject({ class: 'unknown', error: 'timeout' });
    });
  });

  describe('probeTrackingLivenessHop', () => {
    it('probes an Optimise URL and maps a soft-200 to paused_interstitial', async () => {
      get.mockResolvedValue({ status: 200, headers: {}, data: '' });
      await expect(
        probeTrackingLivenessHop('optimise', 'https://clk.omgt1.com/c/1'),
      ).resolves.toMatchObject({
        class: 'paused_interstitial',
        status: 200,
        error: null,
      });
    });

    it('probes an AccessTrade URL and maps a merchant redirect', async () => {
      get.mockResolvedValue({
        status: 302,
        headers: { location: 'https://merchant.example/' },
        data: '',
      });
      await expect(
        probeTrackingLivenessHop('accesstrade', 'https://atth.me/go/1'),
      ).resolves.toMatchObject({
        class: 'merchant',
        host: 'merchant.example',
      });
    });

    it('probes an Impact URL and maps a merchant redirect', async () => {
      get.mockResolvedValue({
        status: 302,
        headers: { location: 'https://merchant.example/' },
        data: '',
      });
      await expect(
        probeTrackingLivenessHop('impact', 'https://brand.sjv.io/c/1/2/3'),
      ).resolves.toMatchObject({
        class: 'merchant',
        host: 'merchant.example',
      });
    });
  });
});
