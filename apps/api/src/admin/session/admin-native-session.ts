import {
  IsEmail,
  IsNotEmpty,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * Native admin session support (Phase 2 of the Expo migration).
 *
 * WHY THIS EXISTS
 *
 * The web admin refreshes with an httpOnly cookie, origin-gated by
 * `isAdminSessionOrigin`. Neither half of that survives React Native: there is
 * no browser cookie jar and no httpOnly semantics, and a native client sends no
 * browser `Origin`, so the existing route answers it with 403 (verified against
 * api-preview 2026-08-09 — see knowledge/delivery/admin-session-origin.md).
 *
 * WHY DROPPING THE ORIGIN CHECK IS SAFE *HERE* AND NOT THERE
 *
 * The origin gate protects an AMBIENT credential. A browser attaches the
 * refresh cookie automatically, so without the gate any same-site script — the
 * customer app, say — could call refresh with `credentials: 'include'` and read
 * an admin token out of the response. That is the customer-app-XSS → admin
 * session path the gate closes, and it must stay closed.
 *
 * This route takes the refresh token in the request BODY. Nothing is attached
 * automatically, so there is no ambient credential to steal: a caller must
 * already possess the token. Script in another origin cannot read a native
 * app's secure storage, so the attack the gate prevents does not apply.
 *
 * The trade is real and worth stating plainly: on native the refresh token is
 * readable by the app's own JavaScript, where on web it is not. That is not a
 * regression introduced here — it is the platform. `expo-secure-store` (the
 * hardware-backed keystore `apps/app` already uses) is the mitigation, and it
 * is why this must never be used by a browser client, which has a strictly
 * better option available.
 *
 * FAIL-CLOSED
 *
 * Disabled unless ADMIN_NATIVE_SESSION_ENABLED is exactly "true" AND
 * ADMIN_NATIVE_SESSION_GENERATION is a valid non-empty generation. The
 * generation is signed into every native access and refresh token and checked
 * on every request, so an operator must rotate it before re-enabling the switch;
 * tokens from the previous generation cannot come back to life.
 */

export const ADMIN_NATIVE_SESSION_FLAG = 'ADMIN_NATIVE_SESSION_ENABLED';
export const ADMIN_NATIVE_SESSION_GENERATION_FLAG =
  'ADMIN_NATIVE_SESSION_GENERATION';

const ADMIN_NATIVE_SESSION_GENERATION_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

export function adminNativeSessionGeneration(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const generation = String(
    env[ADMIN_NATIVE_SESSION_GENERATION_FLAG] ?? '',
  ).trim();
  return ADMIN_NATIVE_SESSION_GENERATION_PATTERN.test(generation)
    ? generation
    : null;
}

/**
 * Whether a signed-in native client may WRITE.
 *
 * Separate from the session flag on purpose. Without it the only choice is
 * all-or-nothing: enabling sign-in to review the auth flow also exposes
 * approving cashback, minting points and changing withdrawal fees, because
 * every write screen sits behind the same door.
 *
 * Server-side, so it can be thrown without a rebuild — unlike an EXPO_PUBLIC_*
 * value, which Metro inlines at build time and which therefore cannot be a kill
 * switch on a native binary at all.
 *
 * Default OFF. A native client that never hears otherwise does not write.
 */
export const ADMIN_NATIVE_WRITES_FLAG = 'ADMIN_NATIVE_WRITES_ENABLED';

/** Exact-string 'true' only, matching every other gate in this stack. */
export function isAdminNativeWritesEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[ADMIN_NATIVE_WRITES_FLAG] === 'true';
}

/** Exact-string enable plus a valid generation; either missing value is OFF. */
export function isAdminNativeSessionEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (
    env[ADMIN_NATIVE_SESSION_FLAG] === 'true' &&
    adminNativeSessionGeneration(env) !== null
  );
}

/**
 * Bounds are a denial-of-service guard, not a validity check — the token is
 * verified cryptographically by AdminSessionService.refresh. A signed admin
 * refresh JWT is a few hundred characters; 4096 is generous and still refuses
 * a megabyte of junk before any parsing work.
 */
export class AdminNativeRefreshDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4096)
  refreshToken!: string;
}

/**
 * Native login credentials.
 *
 * Deliberately has NO `rememberMe`, unlike LoginAdminDto. On web that flag
 * stretches the refresh token to 30 days, which is a reasonable trade for a
 * browser on a desk. A phone goes everywhere and is lost far more often, so a
 * native session is always the 7-day default — and because the field does not
 * exist on the DTO, the global ValidationPipe's whitelist strips any attempt to
 * send one rather than silently honouring it.
 */
export class AdminNativeLoginDto {
  @IsEmail()
  @IsNotEmpty()
  email!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  password!: string;
}
