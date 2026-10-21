import { GoneException } from '@nestjs/common';
import type { AdminActor } from './activity/admin-activity.actor';
import type { AppendActivityInput } from './activity/admin-activity.service';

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

/**
 * Admin activity action written for every refused attempt, so an operator or
 * script still calling the frozen route is visible in Platform Activity.
 */
export const ADD_CONVERSION_REFUSED_ACTION = 'conversion.create_refused';

const ADD_CONVERSION_FROZEN_MESSAGE =
  'Adding a conversion by hand is switched off. Orders come only from partner records. To pay a member by hand, use Create Reward.';

export function addConversionFrozen(): GoneException {
  return new GoneException({
    code: ADD_CONVERSION_FROZEN,
    message: ADD_CONVERSION_FROZEN_MESSAGE,
  });
}

/**
 * The audit row for one refused attempt. It records who asked and why it was
 * refused, and nothing from the request body: the body is untrusted, may name
 * a member, and created nothing.
 */
export function addConversionRefusedActivity(
  actor: AdminActor,
): AppendActivityInput {
  return {
    actor_type: 'admin',
    actor_id: actor.id,
    actor_label: actor.label,
    action: ADD_CONVERSION_REFUSED_ACTION,
    entity_type: 'conversion',
    summary:
      'Add conversion refused: adding a conversion by hand is switched off. Nothing was created.',
    metadata: {
      refusal: ADD_CONVERSION_FROZEN,
      route: 'POST /admin/add-conversion',
    },
  };
}
