import axios from 'axios';
import {
  classifyOptimiseTrackingHop,
  isOptimiseTrackingUrl,
  probeOptimiseTrackingHop,
} from './optimise-tracking-hop';

jest.mock('axios');
const get = axios.get as jest.Mock;

describe('Optimise tracking hop (#3112)', () => {
  const OLD_HOSTS = process.env.OPTIMISE_TRACKING_HOSTS;

  afterEach(() => {
    if (OLD_HOSTS === undefined) delete process.env.OPTIMISE_TRACKING_HOSTS;
    else process.env.OPTIMISE_TRACKING_HOSTS = OLD_HOSTS;
    jest.clearAllMocks();
  });

  describe('isOptimiseTrackingUrl', () => {
    it('accepts documented Optimise hosts and configured extras', () => {
      process.env.OPTIMISE_TRACKING_HOSTS = 'track.optimisemedia.com';
      expect(isOptimiseTrackingUrl('https://clk.omgt1.com/c/1')).toBe(true);
      expect(isOptimiseTrackingUrl('https://track.optimisemedia.com/c/1')).toBe(
        true,
      );
      expect(isOptimiseTrackingUrl('https://shop.example/c/1')).toBe(false);
    });
  });

  describe('classifyOptimiseTrackingHop', () => {
    it('marks a redirect that leaves Optimise hosts as merchant', () => {
      expect(
        classifyOptimiseTrackingHop({
          status: 302,
          location: 'https://www.shopee.co.th/home',
        }),
      ).toBe('merchant');
    });

    it('keeps a stay-on-network redirect as unknown', () => {
      expect(
        classifyOptimiseTrackingHop({
          status: 302,
          location: 'https://omgt1.com/paused',
        }),
      ).toBe('unknown');
    });

    it('keeps a soft-200 as unknown', () => {
      expect(classifyOptimiseTrackingHop({ status: 200 })).toBe('unknown');
    });
  });

  describe('probeOptimiseTrackingHop', () => {
    it('refuses a non-Optimise host without calling the network', async () => {
      await expect(
        probeOptimiseTrackingHop('https://shop.example/track'),
      ).resolves.toMatchObject({
        class: 'unknown',
        error: 'not_optimise_host',
      });
      expect(get).not.toHaveBeenCalled();
    });

    it('classifies a live redirect off Optimise as merchant', async () => {
      get.mockResolvedValue({
        status: 302,
        headers: { location: 'https://merchant.example/' },
        data: '',
      });
      await expect(
        probeOptimiseTrackingHop('https://clk.omgt1.com/c/99'),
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
