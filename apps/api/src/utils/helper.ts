// prod-readiness F14/F15/F17/F18: the display/leaderboard/cron FX helpers used
// an un-cached, un-timed fetch that failed hard on any transient blip (silent
// under-reporting on dashboards; a mid-loop NaN throw that aborted the whole
// point-payout batch). Backport the withdraw path's fetchRate resilience: a
// short in-memory cache + request timeout + serve-last-known on failure, so a
// transient outage is absorbed rather than corrupting output. Only a genuine
// COLD-CACHE outage still returns the legacy null/[] sentinel, so every existing
// caller contract is preserved.
//
// #3097 — when Nest has wired Mongo persistence (`configureFxRatePersistence`),
// a cold in-memory cache after deploy still serves the last-good DB snapshot
// before falling through to null. Live fetch failures with no memory and no DB
// also fire the cold-failure alert hook (ops email, at most once per base/day).
import { getFxRatePersistence } from 'src/fx/fx-rate-persistence';

const FX_TTL_MS = 10 * 60 * 1000;
const FX_TIMEOUT_MS = 5000;
const fxRatesCache = new Map<
  string,
  { rates: Record<string, number>; expiresAt: number }
>();

/** Test seam: drop the process-local FX table so the next call is cold. */
function resetFxRatesCacheForTests(): void {
  fxRatesCache.clear();
}

async function fetchExchangeRates(
  base: string,
): Promise<Record<string, number> | null> {
  const now = Date.now();
  const cached = fxRatesCache.get(base);
  if (cached && cached.expiresAt > now) {
    return cached.rates;
  }

  const persistence = getFxRatePersistence();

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
      fxRatesCache.set(base, { rates, expiresAt: now + FX_TTL_MS });
      if (persistence) {
        void persistence.saveLastGood(base, rates);
      }
      return rates;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    // Fail-soft: serve the last-known rates through a transient outage. Only a
    // cold cache falls through — first process memory, then the DB snapshot
    // that survives deploys (#3097).
    if (cached) {
      return cached.rates;
    }
    if (persistence) {
      const fromDb = await persistence.loadLastGood(base);
      if (fromDb) {
        fxRatesCache.set(base, { rates: fromDb, expiresAt: now + FX_TTL_MS });
        return fromDb;
      }
      persistence.onColdFetchFailure?.(base);
    }
    console.error(`Error fetching exchange rates for ${base}:`, error);
    return null;
  }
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
  fetchExchangeRates,
  resetFxRatesCacheForTests,
};
