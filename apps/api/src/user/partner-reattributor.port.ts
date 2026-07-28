/**
 * Cross-module port so `UserIdentityService.link()` can call into the
 * partner-program's re-attribution logic WITHOUT UserModule taking a static
 * dependency on PartnerModule (which would be a cycle — PartnerModule
 * already imports UserModule for identity resolution).
 *
 * PartnerModule registers `PartnerIdentityReattributionService` under
 * `PARTNER_REATTRIBUTOR` via `useExisting`. UserIdentityService uses
 * `@Optional() @Inject(PARTNER_REATTRIBUTOR)`, so:
 *
 * - When PartnerModule is loaded (production, admin API), links trigger a
 *   best-effort re-attribution scan of the quarantined receipts pile.
 * - When PartnerModule is not loaded (e.g. an isolated Jest test spinning
 *   up only UserModule), the port resolves to `null` and `link()` behaves
 *   exactly as it did before Phase 6 landed.
 *
 * Errors thrown by the reattributor MUST be swallowed by the caller — the
 * identity link is the primary invariant; a delayed reward reconciliation
 * must never fail a sign-in. See the try/catch around the call site.
 */

import { Types } from 'mongoose';

export const PARTNER_REATTRIBUTOR = Symbol.for('PARTNER_REATTRIBUTOR');

export interface PartnerReattributor {
  reattributeQuarantined(input: {
    userId: Types.ObjectId | string;
    provider: string;
    externalUserId: string;
  }): Promise<number>;
}
