import { GoneException } from '@nestjs/common';

/**
 * #3114 S1 (owner decision 2 Oct 2026, recorded in epic #3127): orders come
 * only from partner records. Admin "Add conversion" is frozen as a way to
 * create one, so POST /admin/add-conversion answers this refusal for every
 * body and never reaches `AdminService.addManualConversion`.
 *
 * 410 rather than 403 or 404: the route still exists and the caller may be
 * fully authorised, but the capability has been withdrawn on purpose. The code
 * is on the SanitisedExceptionFilter allowlist so a client can tell this apart
 * from any other 410.
 *
 * Paying a member by hand stays possible through Create Reward
 * (POST /withdraw/create-conversion-reward), which this freeze does not touch.
 */
export const ADD_CONVERSION_FROZEN = 'ADD_CONVERSION_FROZEN';

const ADD_CONVERSION_FROZEN_MESSAGE =
  'Adding a conversion by hand is switched off. Orders come only from partner records. To pay a member by hand, use Create Reward.';

export function addConversionFrozen(): GoneException {
  return new GoneException({
    code: ADD_CONVERSION_FROZEN,
    message: ADD_CONVERSION_FROZEN_MESSAGE,
  });
}
