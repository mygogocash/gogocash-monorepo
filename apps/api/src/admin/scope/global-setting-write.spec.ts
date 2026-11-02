import { ForbiddenException } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from './admin-geo-scope';
import { requireGlobalSettingWrite } from './global-setting-write';

/*
 * #5301: a setting that applies to every country (the referral offer card,
 * a paid product's access mode, the credit-score set-up) is changed only by
 * an admin whose scope is worldwide: head office or a region lead, the rule
 * the Fee structure page and `assertCanMutateGlobal` use. A country team is
 * refused with an allowlisted code and plain words.
 */

const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const REFUSAL = {
  code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
  message:
    'This setting applies to every country, so a country team cannot change it. Nothing was saved.',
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

describe('requireGlobalSettingWrite (#5301)', () => {
  const req = { user: { sub: 'admin-1' } };

  it.each<[string, AdminGeoAccess]>([
    ['head office', HQ_ACCESS],
    ['a region lead', SEA_REGION],
  ])('given %s > then the write goes ahead', async (_label, access) => {
    const scope = scopeAnswering(access);

    await expect(
      requireGlobalSettingWrite(scope, req),
    ).resolves.toBeUndefined();
    expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
  });

  it.each<[string, AdminGeoAccess]>([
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
