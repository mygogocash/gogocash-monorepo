import { createHash } from 'node:crypto';

/**
 * Identity of an Optimise mint whose destination is empty. Shared with the
 * Shop Now readiness check so a saved default link is the mint's own row.
 */
export const OPTIMISE_GENERAL_DESTINATION_SENTINEL =
  'optimise-general-destination';

export function optimiseGeneralDestinationHash(): string {
  return createHash('sha256')
    .update(OPTIMISE_GENERAL_DESTINATION_SENTINEL, 'utf8')
    .digest('hex');
}
