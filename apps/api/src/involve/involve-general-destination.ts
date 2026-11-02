import { createHash } from 'node:crypto';

/**
 * Identity of an Involve mint whose destination is empty. The deeplink row
 * stores this hash, not a hash of the empty string, so a saved default link
 * can be told apart from a page link. Shared with the Shop Now readiness
 * check so the count uses the mint's own identity.
 */
export const INVOLVE_GENERAL_DESTINATION_SENTINEL =
  'gogocash:affiliate:general-destination:v1';

export function involveGeneralDestinationHash(): string {
  return createHash('sha256')
    .update(INVOLVE_GENERAL_DESTINATION_SENTINEL, 'utf8')
    .digest('hex');
}
