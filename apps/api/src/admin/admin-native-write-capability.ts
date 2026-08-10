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
 *  2. the handler declares a capability through this metadata decorator;
 *  3. this committed review artifact names the capability; and
 *  4. the current environment explicitly enables that capability.
 */
export const ADMIN_NATIVE_WRITE_CAPABILITY_KEY =
  'admin_native_write_capability';
export const ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG =
  'ADMIN_NATIVE_WRITE_CAPABILITIES';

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

export const AdminNativeWriteCapability = (capability: string) =>
  SetMetadata(ADMIN_NATIVE_WRITE_CAPABILITY_KEY, capability);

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
