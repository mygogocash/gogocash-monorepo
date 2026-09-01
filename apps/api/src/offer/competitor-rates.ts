import { BadRequestException } from '@nestjs/common';

export const COMPETITOR_PLATFORMS = ['shopback', 'magpie'] as const;
export type CompetitorPlatform = (typeof COMPETITOR_PLATFORMS)[number];

export const COMPETITOR_RATE_CAVEATS = [
  'none',
  'in_app_only',
  'web_excluded',
] as const;
export type CompetitorRateCaveat = (typeof COMPETITOR_RATE_CAVEATS)[number];

const COMPETITOR_RATES_MAX = 8;

export type CompetitorRate = {
  platform: CompetitorPlatform;
  net_rate_percent: number;
  as_of: string;
  caveat: CompetitorRateCaveat;
};

const PLATFORM_SET = new Set<string>(COMPETITOR_PLATFORMS);
const CAVEAT_SET = new Set<string>(COMPETITOR_RATE_CAVEATS);
const AS_OF_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isCompetitorPlatform(value: unknown): value is CompetitorPlatform {
  return typeof value === 'string' && PLATFORM_SET.has(value);
}

function isCompetitorCaveat(value: unknown): value is CompetitorRateCaveat {
  return typeof value === 'string' && CAVEAT_SET.has(value);
}

function isCalendarDate(value: string): boolean {
  if (!AS_OF_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() + 1 === month &&
    check.getUTCDate() === day
  );
}

function parseNetRatePercent(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100) / 100;
}

export function competitorRateForPlatform(
  rates: readonly CompetitorRate[] | null | undefined,
  platform: CompetitorPlatform,
): CompetitorRate | null {
  if (!rates) return null;
  return rates.find((row) => row.platform === platform) ?? null;
}

/**
 * Parse admin `competitor_rates` JSON. Absent/blank leaves the stored array
 * unchanged. Present-but-invalid is a 400 so a success toast cannot drop rows.
 */
export function parseCompetitorRatesField(
  value: unknown,
): CompetitorRate[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    if (!Array.isArray(value)) {
      throw new BadRequestException('competitor_rates must be a JSON array');
    }
    return normalizeCompetitorRates(value);
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined') {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new BadRequestException('competitor_rates must be a JSON array');
  }
  if (!Array.isArray(parsed)) {
    throw new BadRequestException('competitor_rates must be a JSON array');
  }
  return normalizeCompetitorRates(parsed);
}

function normalizeCompetitorRates(rows: unknown[]): CompetitorRate[] {
  if (rows.length > COMPETITOR_RATES_MAX) {
    throw new BadRequestException(
      `competitor_rates accepts at most ${COMPETITOR_RATES_MAX} rows`,
    );
  }
  const seen = new Set<CompetitorPlatform>();
  const out: CompetitorRate[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new BadRequestException('competitor_rates rows must be objects');
    }
    const record = row as Record<string, unknown>;
    if (!isCompetitorPlatform(record.platform)) {
      throw new BadRequestException(
        'competitor_rates platform must be shopback or magpie',
      );
    }
    if (seen.has(record.platform)) {
      throw new BadRequestException(
        `competitor_rates allows one row per platform (${record.platform} duplicated)`,
      );
    }
    seen.add(record.platform);
    const netRate = parseNetRatePercent(record.net_rate_percent);
    if (netRate == null) {
      throw new BadRequestException(
        'competitor_rates net_rate_percent must be 0–100',
      );
    }
    if (typeof record.as_of !== 'string' || !isCalendarDate(record.as_of)) {
      throw new BadRequestException(
        'competitor_rates as_of must be YYYY-MM-DD',
      );
    }
    if (!isCompetitorCaveat(record.caveat)) {
      throw new BadRequestException(
        'competitor_rates caveat must be none, in_app_only, or web_excluded',
      );
    }
    out.push({
      platform: record.platform,
      net_rate_percent: netRate,
      as_of: record.as_of,
      caveat: record.caveat,
    });
  }
  return out;
}

/**
 * Label-only projection for public GET /offer/:id. Skips invalid/zero rows
 * instead of 400 — stored admin data must not 500 the shop page.
 * Never include this on list GET /offer.
 */
export function publicCompetitorRateLabels(value: unknown): CompetitorRate[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<CompetitorPlatform>();
  const out: CompetitorRate[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    if (!isCompetitorPlatform(record.platform)) continue;
    if (seen.has(record.platform)) continue;
    const netRate = parseNetRatePercent(record.net_rate_percent);
    if (netRate == null || netRate <= 0) continue;
    if (typeof record.as_of !== 'string' || !isCalendarDate(record.as_of)) {
      continue;
    }
    if (!isCompetitorCaveat(record.caveat)) continue;
    seen.add(record.platform);
    out.push({
      platform: record.platform,
      net_rate_percent: netRate,
      as_of: record.as_of,
      caveat: record.caveat,
    });
  }
  return out;
}
