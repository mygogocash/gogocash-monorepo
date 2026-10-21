import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

export const GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV =
  'GOLINK_PREVIEW_REQUIRE_SIGNIN';

/**
 * #2587 — founder decision 2026-10-03: GoGoLink paste-to-resolve requires
 * sign-in. Only the literal `"1"` turns the API enforcement on; unset and every
 * other value keep POST /golink/preview public, exactly as before.
 *
 * Read per request, so flipping or unsetting it needs no deploy. It stays off
 * until the app release that sends the member token (and gates guests) has
 * been adopted: installed native builds post the preview with no token, so
 * turning it on earlier would answer every one of their pastes with 401.
 */
export function isGoLinkPreviewSignInRequired(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV] === '1';
}

/**
 * The flag-conditional member gate for POST /golink/preview.
 *
 * Flag off: allows the request without looking at it, so the route behaves as
 * the public route it was (the rate limit after it is unchanged).
 *
 * Flag on: delegates to the house member guards in the house order:
 * FirebaseAuthGuard (401 without a valid member token, session revocation
 * honoured), then TermsAcceptanceGuard with the route's `@TermsAccess`
 * classification. Neither check is re-implemented here.
 */
@Injectable()
export class GoLinkPreviewSignInGuard implements CanActivate {
  constructor(
    private readonly firebaseAuth: FirebaseAuthGuard,
    private readonly termsAcceptance: TermsAcceptanceGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!isGoLinkPreviewSignInRequired()) {
      return true;
    }
    if (!(await this.firebaseAuth.canActivate(context))) {
      return false;
    }
    return this.termsAcceptance.canActivate(context);
  }
}
