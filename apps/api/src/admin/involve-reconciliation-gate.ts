import { ForbiddenException } from '@nestjs/common';

import { isInvolveReconciliationEnabled } from 'src/withdraw/involve-reconciliation-enabled';

/**
 * What an admin partner re-read answers while the switch is off. They are the
 * words the month Apply already used, so every refusal reads the same.
 */
const INVOLVE_RECONCILIATION_OFF =
  'Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).';

/**
 * #5211 (founder, 2 Nov 2026): one switch stops every partner re-read. An
 * admin re-read calls this before it reaches Involve, so with
 * `INVOLVE_RECONCILIATION_ENABLED=false` it answers 403 and reads nothing.
 * Only the exact word `false` stops it, and the switch is read on every call.
 */
export function assertInvolveReconciliationEnabled(): void {
  if (!isInvolveReconciliationEnabled()) {
    throw new ForbiddenException(INVOLVE_RECONCILIATION_OFF);
  }
}
