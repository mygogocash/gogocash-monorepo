import axios from 'axios';
import {
  classifyAccesstradeTrackingHop,
  isAccesstradeTrackingUrl,
  probeAccesstradeTrackingHop,
} from './accesstrade-tracking-hop';

jest.mock('axios');
const get = axios.get as jest.Mock;

describe('AccessTrade tracking hop (#4956)', () => {
  const OLD_HOSTS = process.env.ACCESSTRADE_TRACKING_HOSTS;

  afterEach(() => {
    if (OLD_HOSTS === undefined) delete process.env.ACCESSTRADE_TRACKING_HOSTS;
    else process.env.ACCESSTRADE_TRACKING_HOSTS = OLD_HOSTS;
    jest.clearAllMocks();
  });

  describe('isAccesstradeTrackingUrl', () => {
    it('accepts documented AccessTrade hosts and configured extras', () => {
      process.env.ACCESSTRADE_TRACKING_HOSTS = 'click.at.partner.example';
      expect(isAccesstradeTrackingUrl('https://atth.me/go/1')).toBe(true);
      expect(
        isAccesstradeTrackingUrl('https://click.at.partner.example/go/1'),
      ).toBe(true);
      expect(isAccesstradeTrackingUrl('https://shop.example/go/1')).toBe(false);
    });
  });

  describe('classifyAccesstradeTrackingHop', () => {
    it('marks a redirect that leaves AccessTrade hosts as merchant', () => {
      expect(
        classifyAccesstradeTrackingHop({
          status: 302,
          location: 'https://www.shopee.co.th/home',
        }),
      ).toBe('merchant');
    });

    it('keeps a stay-on-network redirect as unknown', () => {
      expect(
        classifyAccesstradeTrackingHop({
          status: 302,
          location: 'https://atth.me/paused',
        }),
      ).toBe('unknown');
    });

    it('keeps a soft-200 as unknown', () => {
      expect(classifyAccesstradeTrackingHop({ status: 200 })).toBe('unknown');
    });
  });

  describe('probeAccesstradeTrackingHop', () => {
    it('refuses a non-AccessTrade host without calling the network', async () => {
      await expect(
        probeAccesstradeTrackingHop('https://shop.example/track'),
      ).resolves.toMatchObject({
        class: 'unknown',
        error: 'not_accesstrade_host',
      });
      expect(get).not.toHaveBeenCalled();
    });

    it('classifies a live redirect off AccessTrade as merchant', async () => {
      get.mockResolvedValue({
        status: 302,
        headers: { location: 'https://merchant.example/' },
        data: '',
      });
      await expect(
        probeAccesstradeTrackingHop('https://atth.me/go/99'),
      ).resolves.toMatchObject({
        class: 'merchant',
        host: 'merchant.example',
        error: null,
        remap_previous_offer_id: null,
        remap_next_offer_id: null,
      });
    });
  });
});
