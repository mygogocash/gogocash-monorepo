import { SetMetadata } from '@nestjs/common';

import type { PlayIntegrityActionName } from './play-integrity-actions';

export const PLAY_INTEGRITY_ACTION_KEY = 'play-integrity:action';

export type PlayIntegrityActionMetadata = {
  action: PlayIntegrityActionName;
  /**
   * The route is shared with a client that can never produce a token (the
   * MiniPay web client on the manual request), so `require` mode must not
   * refuse a request for carrying none — which also means `require` cannot
   * demand a token from Android on this route. A token that IS presented is
   * still verified.
   */
  tokenOptional: boolean;
};

/**
 * Names the money action PlayIntegrityGuard verifies on this route. Required
 * on every route the guard is attached to: without it the guard fails with a
 * 500 rather than guess which action a nonce should have been minted for.
 */
export const PlayIntegrityAction = (
  action: PlayIntegrityActionName,
  options?: { tokenOptional?: boolean },
) =>
  SetMetadata<string, PlayIntegrityActionMetadata>(PLAY_INTEGRITY_ACTION_KEY, {
    action,
    tokenOptional: options?.tokenOptional === true,
  });
