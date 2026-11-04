import {
  isReleasableOriginalConversionStatus,
  isReleasableQuarantineReason,
} from 'src/common/conversion-status';
import {
  HOLD_RELEASE_FIELD,
  holdReleaseOf,
} from 'src/involve/hold-release-receipt';
import { QUARANTINE_STATUS } from 'src/involve/postback-attribution';

/**
 * #3095, owner rule D1 (#3127): members see Pending, Confirmed or Rejected,
 * and anything the team is still checking shows as Pending. The server sends
 * the word, so every app build shows it.
 *
 * A held (`quarantined`) order is still being checked while the Held screen
 * could still release it: `heldReleaseRefusal` in
 * admin-money-operations.service.ts, read here from the same stored facts.
 * Two deliberate differences, pinned in member-held-status.spec.ts:
 * - a row waiting for an FX rate (#3097) counts, because its release waits
 *   only for the rate;
 * - a refusal fact that reads null is not a refusal. A projection of a
 *   missing field may read null, and the release only ever writes a string.
 *
 * Every other hold keeps its stored status and its place in the wallet: a
 * partner refusal, an order already compensated (#3114), a security or replay
 * hold (D35), an integrity hold, a release refused before (#1874), a released
 * row held again, and any reason not listed as releasable. No release can pay
 * those, so Pending would promise money that no path pays.
 *
 * `facts` stay on the server. `flag_reason` names the guard that held the
 * order, and a member must never learn it.
 */
export function isHoldStillUnderReview(
  row: {
    readonly conversion_status?: unknown;
    readonly original_conversion_status?: unknown;
  },
  facts: {
    readonly flag_reason?: unknown;
    readonly release_refused_reason?: unknown;
    readonly hold_release?: unknown;
  },
): boolean {
  if (row.conversion_status !== QUARANTINE_STATUS) return false;
  if (!isReleasableQuarantineReason(facts.flag_reason)) return false;
  if (!isReleasableOriginalConversionStatus(row.original_conversion_status)) {
    return false;
  }
  if (
    facts.release_refused_reason !== undefined &&
    facts.release_refused_reason !== null
  ) {
    return false;
  }
  return holdReleaseOf({ [HOLD_RELEASE_FIELD]: facts.hold_release }) === null;
}
