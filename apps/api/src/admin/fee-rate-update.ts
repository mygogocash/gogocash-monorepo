import { BadRequestException } from '@nestjs/common';
import { hasAtMostDecimalPlaces } from 'src/common/admin-money-amount';
import { requireFiniteNumber } from 'src/common/mongo-query';
import type {
  FeeWithdrawRegionDto,
  UpdateFeeRateDto,
} from './dto/update-admin.dto';
import type { AdminGeoAccess } from './scope/admin-geo-scope';
import { assertGlobalSettingWrite } from './scope/global-setting-write';

/** At most two decimal places, for every fee amount and percent. */
const FEE_DECIMAL_PLACES = 2;

const NUMERIC_FIELDS: Array<[keyof UpdateFeeRateDto, string]> = [
  ['system', 'system fee'],
  ['store', 'store fee'],
  ['minimum_withdraw', 'minimum withdraw'],
  ['minimum_withdraw_thb', 'minimum withdraw thb'],
  ['minimum_withdraw_usd', 'minimum withdraw usd'],
  ['fee_withdraw_thb', 'fee withdraw thb'],
  ['fee_withdraw_usd', 'fee withdraw usd'],
  ['global_max_cap_percent', 'global max cap percent'],
  ['global_max_cap_amount', 'global max cap amount'],
  ['global_withdraw_fee', 'global withdrawal fee'],
  ['global_minimum_withdraw', 'global minimum withdrawal'],
  ['referral_bonus_percent', 'referral bonus percent'],
];

const WITHDRAWAL_PAIRS: Array<{
  feeKey: string;
  minimumKey: string;
  label: string;
}> = [
  {
    feeKey: 'global_withdraw_fee',
    minimumKey: 'global_minimum_withdraw',
    label: 'global withdrawal',
  },
  {
    feeKey: 'fee_withdraw_thb',
    minimumKey: 'minimum_withdraw_thb',
    label: 'THB withdrawal',
  },
  {
    feeKey: 'fee_withdraw_usd',
    minimumKey: 'minimum_withdraw_usd',
    label: 'USD withdrawal',
  },
];

const REGION_DECIMAL_FIELDS: Array<[string, string]> = [
  ['feeWithdraw', 'withdrawal fee'],
  ['minimumWithdraw', 'minimum withdrawal'],
  ['max_cap_percent', 'max cap percent'],
  ['max_cap_amount', 'max cap amount'],
];

function normalizeCurrency(value: string, label: string): string {
  const normalized = value.trim().toUpperCase();
  if (!/^[A-Z]{3,8}$/.test(normalized)) {
    throw new BadRequestException(
      `${label} must be a 3-8 letter currency code`,
    );
  }
  return normalized;
}

function normalizeRegion(region: FeeWithdrawRegionDto) {
  const countryCode = region.countryCode.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)) {
    throw new BadRequestException('country code must use two letters');
  }
  const currency = normalizeCurrency(region.currency, 'currency');
  const mode = region.max_cap_mode === 'fixed' ? 'fixed' : 'percent';
  const percent = requireFiniteNumber(
    region.max_cap_percent ?? 0,
    'regional max cap percent',
  );
  if (percent < 0 || percent > 100) {
    throw new BadRequestException(
      'regional max cap percent must be between 0 and 100',
    );
  }
  const amount = requireFiniteNumber(
    region.max_cap_amount ?? 0,
    'regional max cap amount',
  );
  if (amount < 0) {
    throw new BadRequestException(
      'regional max cap amount must be zero or greater',
    );
  }
  const feeWithdraw = requireFiniteNumber(
    region.feeWithdraw,
    'regional withdrawal fee',
  );
  const minimumWithdraw = requireFiniteNumber(
    region.minimumWithdraw,
    'regional minimum withdrawal',
  );
  if (feeWithdraw < 0 || minimumWithdraw < 0) {
    throw new BadRequestException(
      'regional withdrawal values must be zero or greater',
    );
  }
  return {
    id: region.id.trim(),
    countryCode,
    currency,
    feeWithdraw,
    minimumWithdraw,
    max_cap_mode: mode,
    max_cap_percent: percent,
    max_cap_amount: amount,
    max_cap_currency: normalizeCurrency(
      region.max_cap_currency ?? currency,
      'regional max cap currency',
    ),
  };
}

export function buildFeeRateUpdate(
  dto: UpdateFeeRateDto,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const [key, label] of NUMERIC_FIELDS) {
    const value = dto[key];
    if (value === undefined || value === null) continue;
    const normalized = requireFiniteNumber(value, label);
    if (normalized < 0) {
      throw new BadRequestException(`${label} must be zero or greater`);
    }
    if (
      (key === 'system' ||
        key === 'global_max_cap_percent' ||
        key === 'referral_bonus_percent') &&
      normalized > 100
    ) {
      throw new BadRequestException(`${label} must be between 0 and 100`);
    }
    fields[key] = normalized;
  }

  if (dto.global_max_cap_mode !== undefined) {
    fields.global_max_cap_mode =
      dto.global_max_cap_mode === 'fixed' ? 'fixed' : 'percent';
  }
  if (dto.global_max_cap_currency !== undefined) {
    fields.global_max_cap_currency = normalizeCurrency(
      dto.global_max_cap_currency,
      'global max cap currency',
    );
  }
  if (dto.global_withdraw_currency !== undefined) {
    fields.global_withdraw_currency = normalizeCurrency(
      dto.global_withdraw_currency,
      'global withdrawal currency',
    );
  }

  if (dto.withdraw_regions !== undefined) {
    const normalizedRegions = dto.withdraw_regions.map(normalizeRegion);
    const uniqueMarkets = new Set<string>();
    for (const region of normalizedRegions) {
      const key = `${region.countryCode}|${region.currency}`;
      if (uniqueMarkets.has(key)) {
        throw new BadRequestException(`duplicate fee region ${key}`);
      }
      uniqueMarkets.add(key);
    }
    fields.withdraw_regions = normalizedRegions;

    const thb = normalizedRegions.find(
      (region) => region.currency === 'THB' || region.countryCode === 'TH',
    );
    const usd = normalizedRegions.find(
      (region) => region.currency === 'USD' || region.countryCode === 'US',
    );
    if (thb) {
      fields.fee_withdraw_thb ??= thb.feeWithdraw;
      fields.minimum_withdraw_thb ??= thb.minimumWithdraw;
    }
    if (usd) {
      fields.fee_withdraw_usd ??= usd.feeWithdraw;
      fields.minimum_withdraw_usd ??= usd.minimumWithdraw;
    }
  }

  // The processing-time pair is checked as a whole: both or neither, whole
  // numbers, from 1-30, to 2-30, and from no more than to. It sits outside
  // NUMERIC_FIELDS because the rules compare the two values.
  const processingFrom = dto.withdraw_processing_days_min ?? undefined;
  const processingTo = dto.withdraw_processing_days_max ?? undefined;
  if (processingFrom !== undefined || processingTo !== undefined) {
    if (processingFrom === undefined || processingTo === undefined) {
      throw new BadRequestException(
        'withdrawal processing days need both from and to',
      );
    }
    if (!Number.isInteger(processingFrom) || !Number.isInteger(processingTo)) {
      throw new BadRequestException(
        'withdrawal processing days must be whole numbers',
      );
    }
    if (processingFrom < 1 || processingFrom > 30) {
      throw new BadRequestException(
        'withdrawal processing days from must be between 1 and 30',
      );
    }
    if (processingTo < 2 || processingTo > 30) {
      throw new BadRequestException(
        'withdrawal processing days to must be between 2 and 30',
      );
    }
    if (processingFrom > processingTo) {
      throw new BadRequestException(
        'withdrawal processing days from cannot be more than to',
      );
    }
    fields.withdraw_processing_days_min = processingFrom;
    fields.withdraw_processing_days_max = processingTo;
  }

  return fields;
}

function sameNumber(stored: unknown, value: unknown): boolean {
  return (
    typeof stored === 'number' && typeof value === 'number' && stored === value
  );
}

function merged(
  update: Record<string, unknown>,
  stored: Record<string, unknown>,
  key: string,
): unknown {
  return Object.prototype.hasOwnProperty.call(update, key)
    ? update[key]
    : stored[key];
}

/**
 * A value this request leaves equal to the stored one is not a change.
 * Legacy rows can keep a field that already has more than 2 decimals, or a
 * minimum already at or below its fee, while another field is edited.
 */
function assertAtMostTwoDecimalPlaces(
  value: number,
  label: string,
  stored: unknown,
): void {
  if (hasAtMostDecimalPlaces(value, FEE_DECIMAL_PLACES)) return;
  if (sameNumber(stored, value)) return;
  throw new BadRequestException(`${label} must have at most 2 decimal places`);
}

function assertMinimumAboveFee(
  fee: unknown,
  minimum: unknown,
  storedFee: unknown,
  storedMinimum: unknown,
  label: string,
): void {
  if (typeof fee !== 'number' || typeof minimum !== 'number') return;
  if (minimum > fee) return;
  const minimumChanged = !sameNumber(storedMinimum, minimum);
  const feeChanged = !sameNumber(storedFee, fee);
  if (!minimumChanged && !feeChanged) return;
  const storedAlreadyBroken =
    typeof storedFee === 'number' &&
    typeof storedMinimum === 'number' &&
    storedMinimum <= storedFee;
  // The minimum is the field the rule names. Changing only the fee of a pair
  // that is already broken does not block the save on that untouched minimum.
  if (storedAlreadyBroken && !minimumChanged) return;
  throw new BadRequestException(`${label} minimum must be more than the fee`);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function readRegions(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (row): row is Record<string, unknown> =>
      !!row && typeof row === 'object' && !Array.isArray(row),
  );
}

function matchRegion(
  stored: Record<string, unknown>[],
  used: Set<number>,
  next: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const id = typeof next.id === 'string' ? next.id.trim() : '';
  if (id) {
    const byId = stored.findIndex(
      (row, index) =>
        !used.has(index) && typeof row.id === 'string' && row.id.trim() === id,
    );
    if (byId >= 0) {
      used.add(byId);
      return stored[byId];
    }
  }
  const country = text(next.countryCode);
  const currency = text(next.currency);
  if (!country || !currency) return undefined;
  const key = `${country}|${currency}`;
  const byMarket = stored.findIndex((row, index) => {
    if (used.has(index)) return false;
    return `${text(row.countryCode)}|${text(row.currency)}` === key;
  });
  if (byMarket < 0) return undefined;
  used.add(byMarket);
  return stored[byMarket];
}

function regionPlace(row: Record<string, unknown>): string {
  const country = text(row.countryCode);
  const currency = text(row.currency);
  return country && currency ? `${country} ${currency}` : 'regional';
}

/**
 * Refuses a fee save that introduces more than 2 decimal places, or a
 * withdrawal minimum at or below its fee. Compared with the stored row so an
 * untouched legacy violation does not block a different edit.
 */
export function assertFeeRateUpdate(
  update: Record<string, unknown>,
  before: Record<string, unknown> | null,
): void {
  const stored = before ?? {};
  for (const [key, label] of NUMERIC_FIELDS) {
    const value = update[key];
    if (typeof value !== 'number') continue;
    assertAtMostTwoDecimalPlaces(value, label, stored[key]);
  }

  const storedRegions = readRegions(stored.withdraw_regions);
  const used = new Set<number>();
  for (const region of readRegions(update.withdraw_regions)) {
    const previous = matchRegion(storedRegions, used, region);
    const place = regionPlace(region);
    for (const [key, label] of REGION_DECIMAL_FIELDS) {
      const value = region[key];
      if (typeof value !== 'number') continue;
      assertAtMostTwoDecimalPlaces(value, `${place} ${label}`, previous?.[key]);
    }
    assertMinimumAboveFee(
      region.feeWithdraw,
      region.minimumWithdraw,
      previous?.feeWithdraw,
      previous?.minimumWithdraw,
      place,
    );
  }

  for (const pair of WITHDRAWAL_PAIRS) {
    assertMinimumAboveFee(
      merged(update, stored, pair.feeKey),
      merged(update, stored, pair.minimumKey),
      stored[pair.feeKey],
      stored[pair.minimumKey],
      pair.label,
    );
  }
}

/**
 * Words for a refused change to a fee record that holds no number for the
 * referral bonus yet (#5366 round 2). The admin shows the schema's 10 there
 * while the payout engine pays its own 15, so a region lead's classic save
 * sends back a 10 that is a change; the shared words would point at a box
 * they did not touch.
 */
const REFERRAL_BONUS_NOT_SET =
  'The referral bonus has not been set yet, and only head office can set it. Ask head office to set it first. Nothing was saved.';

/**
 * #5366 (founder decision, 3 Nov 2026): the referral bonus is head office's,
 * like the referral offer card, whose rate falls back to it.
 * - No fee record under this id: the save would create one, and a new record
 *   always carries a referral bonus (the schema's 10 when the request leaves
 *   it out), so only head office creates it.
 * - A request that leaves the bonus out, or sends back the number the record
 *   already holds, does not change it, so a region lead's save of the other
 *   fees still goes ahead.
 * - Any other value from outside head office is refused, including one sent
 *   to a record that holds no number yet (that save would set the rate the
 *   payout engine reads); then the words say head office must set it first.
 */
export function assertReferralBonusWrite(
  update: Record<string, unknown>,
  before: Record<string, unknown> | null,
  access: Pick<AdminGeoAccess, 'scope'>,
): void {
  if (!before) {
    assertGlobalSettingWrite(access);
    return;
  }
  if (!Object.prototype.hasOwnProperty.call(update, 'referral_bonus_percent')) {
    return;
  }
  const stored = before.referral_bonus_percent;
  if (sameNumber(stored, update.referral_bonus_percent)) return;
  if (typeof stored === 'number' && Number.isFinite(stored)) {
    assertGlobalSettingWrite(access);
    return;
  }
  assertGlobalSettingWrite(access, REFERRAL_BONUS_NOT_SET);
}
