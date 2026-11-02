import axios from 'axios';
import {
  classifyImpactTrackingHop,
  isImpactTrackingUrl,
  probeImpactTrackingHop,
} from './impact-tracking-hop';

jest.mock('axios');
const get = axios.get as jest.Mock;

describe('Impact tracking hop (#4956)', () => {
  const OLD_HOSTS = process.env.IMPACT_TRACKING_HOSTS;

  afterEach(() => {
    if (OLD_HOSTS === undefined) delete process.env.IMPACT_TRACKING_HOSTS;
    else process.env.IMPACT_TRACKING_HOSTS = OLD_HOSTS;
    jest.clearAllMocks();
  });

  describe('isImpactTrackingUrl', () => {
    it('accepts documented Impact hosts and configured extras', () => {
      process.env.IMPACT_TRACKING_HOSTS = 'goto.impact.partner.example';
      expect(isImpactTrackingUrl('https://brand.sjv.io/c/1/2/3')).toBe(true);
      expect(
        isImpactTrackingUrl('https://goto.impact.partner.example/c/1/2/3'),
      ).toBe(true);
      expect(isImpactTrackingUrl('https://shop.example/c/1')).toBe(false);
    });
  });

  describe('classifyImpactTrackingHop', () => {
    it('marks a redirect that leaves Impact hosts as merchant', () => {
      expect(
        classifyImpactTrackingHop({
          status: 302,
          location: 'https://www.popai.pro/home',
        }),
      ).toBe('merchant');
    });

    it('keeps a stay-on-network redirect as unknown', () => {
      expect(
        classifyImpactTrackingHop({
          status: 302,
          location: 'https://sjv.io/paused',
        }),
      ).toBe('unknown');
    });

    it('keeps a soft-200 as unknown', () => {
      expect(classifyImpactTrackingHop({ status: 200 })).toBe('unknown');
    });
  });

  describe('probeImpactTrackingHop', () => {
    it('refuses a non-Impact host without calling the network', async () => {
      await expect(
        probeImpactTrackingHop('https://shop.example/track'),
      ).resolves.toMatchObject({
        class: 'unknown',
        error: 'not_impact_host',
      });
      expect(get).not.toHaveBeenCalled();
    });

    it('classifies a live redirect off Impact as merchant', async () => {
      get.mockResolvedValue({
        status: 302,
        headers: { location: 'https://merchant.example/' },
        data: '',
      });
      await expect(
        probeImpactTrackingHop('https://brand.sjv.io/c/1/2/3'),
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
