import { UnprocessableEntityException } from '@nestjs/common';

import {
  BRAND_MINT_CIRCUIT_COOLDOWN_MS,
  BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
  assertBrandMintCircuitAllowsAttempt,
  brandMintCircuitShouldHideCatalog,
  brandMintCircuitState,
  brandMintFailureCircuitInc,
  brandMintSuccessCircuitSet,
  mintOfferLookupAvailabilityFilter,
} from './brand-mint-circuit';

const NOW = new Date('2026-08-29T12:00:00.000Z');

describe('brandMintCircuitState (#2162)', () => {
  it('stays closed below the failure threshold', () => {
    expect(
      brandMintCircuitState(
        {
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 1,
          mint_circuit_last_failure_at: NOW,
        },
        NOW,
      ),
    ).toBe('closed');
    expect(brandMintCircuitState({}, NOW)).toBe('closed');
    expect(brandMintCircuitState(null, NOW)).toBe('closed');
  });

  it('opens at 10 consecutive failures so members stop entering the dead end', () => {
    expect(
      brandMintCircuitState(
        {
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          mint_circuit_last_failure_at: NOW,
        },
        NOW,
      ),
    ).toBe('open');
  });

  it('half-opens after the cooldown so a later mint can recover', () => {
    expect(
      brandMintCircuitState(
        {
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          mint_circuit_last_failure_at: new Date(
            NOW.getTime() - BRAND_MINT_CIRCUIT_COOLDOWN_MS,
          ),
        },
        NOW,
      ),
    ).toBe('half_open');
  });

  it('refuses an open circuit with the same program-unavailable code as a disabled offer', () => {
    try {
      assertBrandMintCircuitAllowsAttempt(
        {
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          mint_circuit_last_failure_at: NOW,
        },
        NOW,
      );
      throw new Error('expected refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(UnprocessableEntityException);
      expect((error as UnprocessableEntityException).getResponse()).toEqual(
        expect.objectContaining({ code: 'PROVIDER_PROGRAM_UNAVAILABLE' }),
      );
    }
    expect(() =>
      assertBrandMintCircuitAllowsAttempt(
        {
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 1,
          mint_circuit_last_failure_at: NOW,
        },
        NOW,
      ),
    ).not.toThrow();
    expect(() =>
      assertBrandMintCircuitAllowsAttempt(
        {
          consecutive_mint_failures: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          mint_circuit_last_failure_at: new Date(
            NOW.getTime() - BRAND_MINT_CIRCUIT_COOLDOWN_MS,
          ),
        },
        NOW,
      ),
    ).not.toThrow();
  });

  it('success clears the counter; failure stamps lastFailureAt', () => {
    expect(brandMintSuccessCircuitSet(NOW)).toEqual({
      consecutive_mint_failures: 0,
      mint_circuit_last_failure_at: null,
      mint_circuit_updated_at: NOW,
    });
    expect(brandMintFailureCircuitInc(NOW)).toEqual({
      mint_circuit_last_failure_at: NOW,
      mint_circuit_updated_at: NOW,
    });
  });

  it('hides the catalog only once consecutive failures reach the open threshold', () => {
    expect(
      brandMintCircuitShouldHideCatalog(
        BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 1,
      ),
    ).toBe(false);
    expect(
      brandMintCircuitShouldHideCatalog(BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD),
    ).toBe(true);
  });

  it('mint lookup filter loads live rows and mint_failures hides at the threshold, and no other hide', () => {
    expect(mintOfferLookupAvailabilityFilter()).toEqual({
      $or: [
        { partner_availability: { $ne: 'unavailable' } },
        {
          partner_hidden_reason: 'mint_failures',
          consecutive_mint_failures: {
            $gte: BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          },
        },
      ],
    });
  });
});
