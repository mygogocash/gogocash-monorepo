import { SetMetadata } from '@nestjs/common';

import { isAdminNativeWritesEnabled } from './session/admin-native-session';

/**
 * Server-authoritative approval for one native admin write capability.
 *
 * Client route gates are navigation controls, not authorization. A native
 * access token can call an API route directly, so an unsafe route is available
 * to native sessions only when all four controls agree:
 *
 *  1. the global emergency switch is enabled;
 *  2. the handler declares a capability through Nest metadata;
 *  3. this committed review artifact names the capability; and
 *  4. the current environment explicitly enables that capability.
 */
export const ADMIN_NATIVE_WRITE_CAPABILITY_KEY =
  'admin_native_write_capability';
export const ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG =
  'ADMIN_NATIVE_WRITE_CAPABILITIES';

/**
 * Every capability an API handler may declare.
 *
 * One source of truth on purpose. The capability string has to match in three
 * places — the handler's metadata, the committed approval below, and the
 * environment allowlist — and only the third is a plain string an operator
 * types. A typo between the first two would leave a screen refused forever
 * while the approval artifact claimed it had been reviewed, so the first two
 * both read from here and a test proves no approval names anything else.
 *
 * Names must survive the comma-separated environment flag: no commas, no
 * whitespace. `<domain>.<verb>`, matching the shape already used in the
 * capability spec's fixture.
 */
export const ADMIN_NATIVE_WRITE_CAPABILITIES = {
  /** POST /admin/wallets/cashback-request/:conversionId — approve credits a wallet. */
  CASHBACK_RESOLVE: 'cashback.resolve',
  /** POST /point/admin-create-point — mints points onto a member's balance. */
  POINT_GRANT: 'point.grant',
  /**
   * PATCH /admin/auth-provider-availability — decides which login buttons a
   * released binary shows. Not a money path, but a wrong iOS value is an App
   * Store Guideline 4.8 exposure on a LIVE listing, where Apple can pull the
   * app rather than reject an update.
   */
  AUTH_PROVIDER_AVAILABILITY_WRITE: 'auth.provider_availability',
  /**
   * PATCH /admin/market-availability — opens or closes a market to account
   * placement and pulls each market's withdrawal-intake brake. Money path
   * twice over: closing the wrong market strands registration for it, and
   * releasing the wrong brake opens payouts in a market with no fee rule.
   */
  MARKET_AVAILABILITY_WRITE: 'market.availability',
  /**
   * PATCH /admin/app-chrome — decides which 4th bottom-nav tab a released
   * binary draws per market. Not a money path, but a wrong value on a live
   * listing is a store-build to undo, same blast radius as the login matrix.
   */
  APP_CHROME_WRITE: 'market.app_chrome',
  /**
   * PUT /admin/home-layout — decides which closed homepage modules a
   * released binary draws per market, and in which order. Declared so
   * native sessions stay refused until a separate review; do not add this
   * to ADMIN_NATIVE_WRITE_APPROVALS.
   */
  HOME_LAYOUT_WRITE: 'market.home_layout',
  /**
   * POST /admin/countries — inserts a country identity row. Declared so
   * native sessions stay refused until a separate review; do not add this
   * to ADMIN_NATIVE_WRITE_APPROVALS.
   */
  COUNTRY_CREATE: 'market.country_create',
  /**
   * POST /admin/tracking-liveness/* — hop probe, unique relink, unhide, and
   * catalog jobs. Declared so native sessions stay refused until a separate
   * review; do not add this to ADMIN_NATIVE_WRITE_APPROVALS.
   */
  TRACKING_LIVENESS_WRITE: 'tracking.liveness',
  /**
   * PATCH/POST/DELETE /admin/product-access — Spend/Compare who-can-use.
   * Declared so native sessions stay refused until a separate review; do
   * not add this to ADMIN_NATIVE_WRITE_APPROVALS.
   */
  PRODUCT_ACCESS_WRITE: 'product.access',
  /**
   * POST /admin/customer-inbox/:threadId/send — replies on LINE OA / Messenger.
   * Declared so native sessions stay refused until a separate review; do
   * not add this to ADMIN_NATIVE_WRITE_APPROVALS.
   */
  SUPPORT_INBOX_SEND: 'support.inbox_send',
} as const;

export type AdminNativeWriteCapabilityName =
  (typeof ADMIN_NATIVE_WRITE_CAPABILITIES)[keyof typeof ADMIN_NATIVE_WRITE_CAPABILITIES];

/**
 * Control 2: mark a handler as a CANDIDATE for native use.
 *
 * Inert on its own — it opens nothing. A declared route is still refused until
 * the global switch is on, this file's approval list names the capability, and
 * the environment allowlist enables it. Declaring is how a route becomes
 * eligible to be reviewed, not how it becomes reachable.
 *
 * The parameter is the union rather than `string` so a handler cannot declare a
 * capability that no approval could ever match.
 */
export const AdminNativeWriteCapability = (
  capability: AdminNativeWriteCapabilityName,
) => SetMetadata(ADMIN_NATIVE_WRITE_CAPABILITY_KEY, capability);

export type AdminNativeWriteApproval = Readonly<{
  capability: string;
  screenRoute: string;
  approvedAt: string;
  approvedBy: string;
  evidence: string;
}>;

/**
 * Deliberately empty: no native money-path parallel run has been accepted.
 * Adding an entry is a reviewed release change, not an environment toggle.
 */
export const ADMIN_NATIVE_WRITE_APPROVALS: readonly AdminNativeWriteApproval[] =
  [];

function normalizedCapability(value: string): string {
  return value.trim();
}

export function configuredAdminNativeWriteCapabilities(
  env: NodeJS.ProcessEnv = process.env,
): ReadonlySet<string> {
  return new Set(
    String(env[ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG] ?? '')
      .split(',')
      .map(normalizedCapability)
      .filter(Boolean),
  );
}

export function isAdminNativeWriteCapabilityApproved(
  capabilityRaw: string | undefined,
  options: {
    env?: NodeJS.ProcessEnv;
    approvals?: readonly AdminNativeWriteApproval[];
  } = {},
): boolean {
  const capability = normalizedCapability(capabilityRaw ?? '');
  if (!capability) return false;
  const env = options.env ?? process.env;
  const approvals = options.approvals ?? ADMIN_NATIVE_WRITE_APPROVALS;
  return (
    isAdminNativeWritesEnabled(env) &&
    approvals.some((approval) => approval.capability === capability) &&
    configuredAdminNativeWriteCapabilities(env).has(capability)
  );
}

export function hasEnabledAdminNativeWriteCapability(
  options: {
    env?: NodeJS.ProcessEnv;
    approvals?: readonly AdminNativeWriteApproval[];
  } = {},
): boolean {
  const env = options.env ?? process.env;
  const approvals = options.approvals ?? ADMIN_NATIVE_WRITE_APPROVALS;
  return approvals.some((approval) =>
    isAdminNativeWriteCapabilityApproved(approval.capability, {
      env,
      approvals,
    }),
  );
}
