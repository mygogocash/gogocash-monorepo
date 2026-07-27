import {
  CONSENT_DECISION_CACHE_MAX_ENTRIES,
  CONSENT_DECISION_CACHE_TTL_MS,
  ConsentDecisionCacheService,
} from './consent-decision-cache.service';

describe('ConsentDecisionCacheService', () => {
  let cache: ConsentDecisionCacheService;

  beforeEach(() => {
    jest.useFakeTimers();
    cache = new ConsentDecisionCacheService();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const key = {
    consentId: 'install-abc',
    userId: '',
    purposeCode: 'product_analytics',
  };

  describe('getOrCompute > cache hit', () => {
    it('given a prior compute > then returns cached value without recomputing', async () => {
      const compute = jest.fn().mockResolvedValue(true);

      await expect(cache.getOrCompute(key, compute)).resolves.toBe(true);
      await expect(cache.getOrCompute(key, compute)).resolves.toBe(true);

      expect(compute).toHaveBeenCalledTimes(1);
    });
  });

  describe('getOrCompute > cache miss', () => {
    it('given an empty cache > then invokes compute and returns its value', async () => {
      const compute = jest.fn().mockResolvedValue(false);

      await expect(cache.getOrCompute(key, compute)).resolves.toBe(false);

      expect(compute).toHaveBeenCalledTimes(1);
    });
  });

  describe('getOrCompute > TTL expiry', () => {
    it('given the TTL has elapsed > then recomputes on the next lookup', async () => {
      const compute = jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await expect(cache.getOrCompute(key, compute)).resolves.toBe(true);

      jest.advanceTimersByTime(CONSENT_DECISION_CACHE_TTL_MS + 1);

      await expect(cache.getOrCompute(key, compute)).resolves.toBe(false);
      expect(compute).toHaveBeenCalledTimes(2);
    });
  });

  describe('getOrCompute > negative caching', () => {
    it('given compute returns false > then caches the deny and skips recompute', async () => {
      const compute = jest.fn().mockResolvedValue(false);

      await expect(cache.getOrCompute(key, compute)).resolves.toBe(false);
      await expect(cache.getOrCompute(key, compute)).resolves.toBe(false);

      expect(compute).toHaveBeenCalledTimes(1);
    });
  });

  describe('getOrCompute > single-flight', () => {
    it('given concurrent misses for the same key > then compute runs once', async () => {
      let resolveCompute!: (value: boolean) => void;
      const compute = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveCompute = resolve;
          }),
      );

      const first = cache.getOrCompute(key, compute);
      const second = cache.getOrCompute(key, compute);

      expect(compute).toHaveBeenCalledTimes(1);

      resolveCompute(true);
      await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
      expect(compute).toHaveBeenCalledTimes(1);
    });
  });

  describe('getOrCompute > eviction', () => {
    it('given the hard size cap is exceeded > then prunes the oldest insertion', async () => {
      const compute = jest.fn().mockResolvedValue(true);

      for (let i = 0; i < CONSENT_DECISION_CACHE_MAX_ENTRIES; i += 1) {
        await cache.getOrCompute(
          {
            consentId: `install-${i}`,
            userId: '',
            purposeCode: 'product_analytics',
          },
          compute,
        );
      }

      // Touch the oldest key while still under TTL — hit should not refresh order.
      const oldestKey = {
        consentId: 'install-0',
        userId: '',
        purposeCode: 'product_analytics',
      };
      await cache.getOrCompute(oldestKey, compute);
      const callsBeforeEviction = compute.mock.calls.length;

      await cache.getOrCompute(
        {
          consentId: 'install-overflow',
          userId: '',
          purposeCode: 'product_analytics',
        },
        compute,
      );

      // Oldest insertion was pruned → next lookup recomputes.
      await cache.getOrCompute(oldestKey, compute);
      expect(compute.mock.calls.length).toBe(callsBeforeEviction + 2);
    });
  });

  describe('invalidate', () => {
    it('given a cached consentId > then drops matching entries so the next read recomputes', async () => {
      const compute = jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await cache.getOrCompute(key, compute);
      cache.invalidate({ consentId: 'install-abc' });

      await expect(cache.getOrCompute(key, compute)).resolves.toBe(false);
      expect(compute).toHaveBeenCalledTimes(2);
    });

    it('given a cached userId > then drops matching entries for that user', async () => {
      const userKey = {
        consentId: '',
        userId: '507f1f77bcf86cd799439011',
        purposeCode: 'marketing_analytics',
      };
      const compute = jest
        .fn()
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await cache.getOrCompute(userKey, compute);
      cache.invalidate({ userId: '507f1f77bcf86cd799439011' });

      await expect(cache.getOrCompute(userKey, compute)).resolves.toBe(false);
      expect(compute).toHaveBeenCalledTimes(2);
    });

    it('given invalidate mid-flight > then the completed result is not stored', async () => {
      let resolveCompute!: (value: boolean) => void;
      const compute = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveCompute = resolve;
          }),
      );

      const pending = cache.getOrCompute(key, compute);
      cache.invalidate({ consentId: 'install-abc' });
      resolveCompute(true);
      await expect(pending).resolves.toBe(true);

      const recompute = jest.fn().mockResolvedValue(false);
      await expect(cache.getOrCompute(key, recompute)).resolves.toBe(false);
      expect(recompute).toHaveBeenCalledTimes(1);
    });
  });
});
