// prod-readiness F14/F15/F17/F18: the display/leaderboard/cron FX helpers used
// an un-cached, un-timed fetch that failed hard on any transient blip (silent
// under-reporting on dashboards; a mid-loop NaN throw that aborted the whole
// point-payout batch). Backport the withdraw path's fetchRate resilience: a
// short in-memory cache + request timeout + serve-last-known on failure, so a
// transient outage is absorbed rather than corrupting output. Only a genuine
// COLD-CACHE outage still returns the legacy null/[] sentinel, so every existing
// caller contract is preserved.
//
// #3097 — when Nest has wired persistence (`configureFxRatePersistence`), every
// good fetch is also stored in Mongo, so a process that restarts while the free
// site is down can still price from the stored table. Every fallback, memory or
// stored, is bounded by FX_LAST_GOOD_MAX_AGE_MS: past that age the helper
// returns the null sentinel and the caller defers rather than price money at an
// old rate. A failed fetch with nothing young enough fires the ops alert hook.
import { cleanFxRates, getFxRatePersistence } from 'src/fx/fx-rate-persistence';

const FX_TTL_MS = 10 * 60 * 1000;
const FX_TIMEOUT_MS = 5000;
/**
 * #3097 — the oldest rate table any fallback may serve, measured from when our
 * server fetched it. The free source publishes once a day, so a table younger
 * than a day is at most one publication behind. There was no limit before
 * #3097; a day is the conservative bound chosen with it.
 */
const FX_LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Clock skew tolerated between the server that stored a table and the reader. */
const FX_FUTURE_SKEW_MS = FX_TTL_MS;
const fxRatesCache = new Map<
  string,
  { rates: Record<string, number>; expiresAt: number; fetchedAt: number }
>();

function isYoungEnough(fetchedAt: number, now: number): boolean {
  const age = now - fetchedAt;
  return (
    Number.isFinite(age) &&
    age <= FX_LAST_GOOD_MAX_AGE_MS &&
    age >= -FX_FUTURE_SKEW_MS
  );
}

/** Test seam: drop the process-local FX table so the next call is cold. */
function resetFxRatesCacheForTests(): void {
  fxRatesCache.clear();
}

/**
 * #3097 — the last good table for `base` without calling the upstream: process
 * memory first, then the stored snapshot. Either is used only while it is
 * younger than FX_LAST_GOOD_MAX_AGE_MS. Never throws; null means "no usable
 * rate", which callers already treat as unpriceable.
 */
async function lastGoodExchangeRates(
  base: string,
  now: number = Date.now(),
): Promise<Record<string, number> | null> {
  const cached = fxRatesCache.get(base);
  if (cached && isYoungEnough(cached.fetchedAt, now)) {
    return cached.rates;
  }
  const persistence = getFxRatePersistence();
  if (!persistence) return null;
  let snapshot: Awaited<ReturnType<typeof persistence.loadLastGood>> = null;
  try {
    snapshot = await persistence.loadLastGood(base);
  } catch {
    snapshot = null;
  }
  const fetchedAt = snapshot?.fetchedAt?.getTime();
  const rates = cleanFxRates(snapshot?.rates);
  if (!rates || fetchedAt === undefined || !isYoungEnough(fetchedAt, now)) {
    return null;
  }
  // Hold the stored table for one TTL so a sustained outage does not read
  // Mongo on every conversion, but never past the age limit.
  fxRatesCache.set(base, {
    rates,
    fetchedAt,
    expiresAt: Math.min(now + FX_TTL_MS, fetchedAt + FX_LAST_GOOD_MAX_AGE_MS),
  });
  return rates;
}

async function fetchExchangeRates(
  base: string,
): Promise<Record<string, number> | null> {
  const now = Date.now();
  const cached = fxRatesCache.get(base);
  if (cached && cached.expiresAt > now) {
    return cached.rates;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
    try {
      const response = await fetch(
        `https://api.exchangerate-api.com/v4/latest/${base}`,
        { signal: controller.signal },
      );
      if (!response.ok) {
        throw new Error(`Failed to fetch exchange rate for ${base}`);
      }
      const data = await response.json();
      const rates = data?.rates;
      if (!rates || typeof rates !== 'object') {
        throw new Error(`Exchange rates not found for ${base}`);
      }
      fxRatesCache.set(base, {
        rates,
        expiresAt: now + FX_TTL_MS,
        fetchedAt: now,
      });
      persistLastGood(base, rates, now);
      return rates;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    // Fail-soft: serve the last-known rates through a transient outage — from
    // process memory, else from the stored snapshot that survives deploys
    // (#3097) — but only while they are young enough. Anything else falls
    // through to the caller's null/[] sentinel.
    const lastGood = await lastGoodExchangeRates(base, now);
    if (lastGood) {
      return lastGood;
    }
    getFxRatePersistence()?.onColdFetchFailure?.(base);
    console.error(`Error fetching exchange rates for ${base}:`, error);
    return null;
  }
}

/** Fire-and-forget: storing the table must never slow down or break pricing. */
function persistLastGood(
  base: string,
  rates: Record<string, number>,
  fetchedAt: number,
): void {
  const persistence = getFxRatePersistence();
  const cleaned = cleanFxRates(rates);
  if (!persistence || !cleaned) return;
  persistence
    .saveLastGood(base, cleaned, new Date(fetchedAt))
    .catch(() => undefined);
}

async function convertToUSD(
  currency: string,
  amount: number,
): Promise<{ usdAmount: number | null; exchangeRate: number | null }> {
  if (currency === 'USD') {
    return { usdAmount: amount, exchangeRate: 1 };
  }

  const rates = await fetchExchangeRates(currency);
  const exchangeRate = rates?.USD;
  if (!exchangeRate || !Number.isFinite(exchangeRate)) {
    return { usdAmount: null, exchangeRate: null };
  }
  return { usdAmount: amount * exchangeRate, exchangeRate };
}

async function convertToTHB(
  currency: string,
  amount: number,
): Promise<{ amount: number | null; exchangeRate: number | null }> {
  if (currency === 'THB') {
    return { amount: amount, exchangeRate: 1 };
  }

  const rates = await fetchExchangeRates(currency);
  const exchangeRate = rates?.THB;
  if (!exchangeRate || !Number.isFinite(exchangeRate)) {
    return { amount: null, exchangeRate: null };
  }
  return { amount: amount * exchangeRate, exchangeRate };
}

async function rateCurrencyUSD(): Promise<{ [key: string]: number }[]> {
  const rates = await fetchExchangeRates('USD');
  // Preserve the legacy sentinel: callers read rate['THB'] and guard on it.
  return (rates as unknown as { [key: string]: number }[]) ?? [];
}

const thaiBanks = [
  {
    code: '002',
    shortName: 'BBL',
    nameEn: 'Bangkok Bank',
    nameTh: 'ธนาคารกรุงเทพ',
  },
  {
    code: '004',
    shortName: 'KBANK',
    nameEn: 'Kasikornbank',
    nameTh: 'ธนาคารกสิกรไทย',
  },
  {
    code: '006',
    shortName: 'KTB',
    nameEn: 'Krungthai Bank',
    nameTh: 'ธนาคารกรุงไทย',
  },
  {
    code: '011',
    shortName: 'TTB',
    nameEn: 'TMBThanachart Bank',
    nameTh: 'ธนาคารทหารไทยธนชาต',
  },
  {
    code: '014',
    shortName: 'SCB',
    nameEn: 'Siam Commercial Bank',
    nameTh: 'ธนาคารไทยพาณิชย์',
  },
  {
    code: '025',
    shortName: 'BAY',
    nameEn: 'Bank of Ayudhya (Krungsri)',
    nameTh: 'ธนาคารกรุงศรีอยุธยา',
  },
  {
    code: '030',
    shortName: 'GSB',
    nameEn: 'Government Savings Bank',
    nameTh: 'ธนาคารออมสิน',
  },
  {
    code: '034',
    shortName: 'BAAC',
    nameEn: 'Bank for Agriculture and Agricultural Cooperatives',
    nameTh: 'ธนาคารเพื่อการเกษตรและสหกรณ์การเกษตร',
  },
  {
    code: '066',
    shortName: 'ISBT',
    nameEn: 'Islamic Bank of Thailand',
    nameTh: 'ธนาคารอิสลามแห่งประเทศไทย',
  },
  {
    code: '069',
    shortName: 'SMEB',
    nameEn: 'SME Development Bank',
    nameTh: 'ธนาคารพัฒนาวิสาหกิจขนาดกลางและขนาดย่อมแห่งประเทศไทย',
  },
  {
    code: '067',
    shortName: 'CIMBT',
    nameEn: 'CIMB Thai Bank',
    nameTh: 'ธนาคารซีไอเอ็มบีไทย',
  },
  {
    code: '068',
    shortName: 'UOBT',
    nameEn: 'United Overseas Bank (Thai)',
    nameTh: 'ธนาคารยูโอบี',
  },
  {
    code: '070',
    shortName: 'LHFG',
    nameEn: 'Land and Houses Bank',
    nameTh: 'ธนาคารแลนด์ แอนด์ เฮ้าส์',
  },
  {
    code: '071',
    shortName: 'TTI',
    nameEn: 'TISCO Bank',
    nameTh: 'ธนาคารทิสโก้',
  },
  {
    code: '073',
    shortName: 'KKP',
    nameEn: 'Kiatnakin Phatra Bank',
    nameTh: 'ธนาคารเกียรตินาคินภัทร',
  },
];
export {
  convertToUSD,
  thaiBanks,
  convertToTHB,
  rateCurrencyUSD,
  lastGoodExchangeRates,
  resetFxRatesCacheForTests,
  FX_LAST_GOOD_MAX_AGE_MS,
};
