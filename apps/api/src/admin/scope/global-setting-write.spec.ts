import { ForbiddenException } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from './admin-geo-scope';
import {
  assertGlobalSettingWrite,
  requireGlobalSettingWrite,
} from './global-setting-write';

/*
 * #5301 / #5326: a setting that applies to every country (the referral offer
 * card, a paid product's access mode, the credit-score set-up) is changed by
 * head office only (founder decision, 2 Nov 2026). A region lead and a
 * country team are refused with an allowlisted code and plain words. The Fee
 * structure page keeps its own rule (`assertCanMutateGlobal`), which still
 * lets a region lead through.
 */

const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: [] },
  countrySet: [],
};
const EMPTY_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const REFUSAL = {
  code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
  message:
    'This setting applies to every country, so only head office can change it. Nothing was saved.',
};

function scopeAnswering(access: AdminGeoAccess) {
  return { resolveFromRequest: jest.fn(async () => access) };
}

async function refusalOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the write to be refused');
}

describe('requireGlobalSettingWrite (#5301, #5326)', () => {
  const req = { user: { sub: 'admin-1' } };

  it('given head office > then the write goes ahead', async () => {
    const scope = scopeAnswering(HQ_ACCESS);

    await expect(
      requireGlobalSettingWrite(scope, req),
    ).resolves.toBeUndefined();
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
  });

  it.each<[string, AdminGeoAccess]>([
    ['a region lead', SEA_REGION],
    ['a region lead with no regions', EMPTY_REGION],
    ['a Thailand team', TH_ONLY],
    ['a country team with no countries', EMPTY_COUNTRY],
  ])(
    'given %s > then 403 with the allowlisted code and plain words',
    async (_label, access) => {
      const error = await refusalOf(
        requireGlobalSettingWrite(scopeAnswering(access), req),
      );

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getStatus()).toBe(403);
      expect((error as ForbiddenException).getResponse()).toEqual(REFUSAL);
    },
  );

  it('given no scope service > then the write is refused, never treated as head office', async () => {
    const error = await refusalOf(requireGlobalSettingWrite(undefined, req));

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toEqual({
      message: 'This setting cannot be changed right now. Nothing was saved.',
    });
  });

  it('given the scope read fails > then the failure escapes and nothing goes ahead', async () => {
    const scope = {
      resolveFromRequest: jest.fn(async () => {
        throw new Error('admin_regions unavailable');
      }),
    };

    await expect(requireGlobalSettingWrite(scope, req)).rejects.toThrow(
      'admin_regions unavailable',
    );
  });
});

/*
 * #5366 (founder decision, 3 Nov 2026): the Fee structure save already holds
 * the admin's scope, so it calls the refusal directly for the referral bonus.
 * Same rule and code, and the same words unless it names a more precise
 * reason.
 */
describe('assertGlobalSettingWrite (#5366)', () => {
  it('given head office > then the write goes ahead', () => {
    expect(() => assertGlobalSettingWrite(HQ_ACCESS)).not.toThrow();
  });

  it.each<[string, AdminGeoAccess]>([
    ['a region lead', SEA_REGION],
    ['a region lead with no regions', EMPTY_REGION],
    ['a Thailand team', TH_ONLY],
    ['a country team with no countries', EMPTY_COUNTRY],
  ])(
    'given %s > then 403 with the allowlisted code and plain words',
    (_label, access) => {
      let error: unknown = 'not refused';
      try {
        assertGlobalSettingWrite(access);
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getStatus()).toBe(403);
      expect((error as ForbiddenException).getResponse()).toEqual(REFUSAL);
    },
  );

  // Review round 2 (L4): the fee save names a more precise reason, under the
  // same code, when the record holds no referral bonus yet.
  it('given a reason of its own > then the same code with those words, and head office still goes ahead', () => {
    const words = 'Head office must set this first. Nothing was saved.';
    let error: unknown = 'not refused';
    try {
      assertGlobalSettingWrite(SEA_REGION, words);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toEqual({
      code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
      message: words,
    });
    expect(() => assertGlobalSettingWrite(HQ_ACCESS, words)).not.toThrow();
  });
});
