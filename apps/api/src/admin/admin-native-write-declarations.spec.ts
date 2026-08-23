import 'reflect-metadata';

import { WalletsController } from './wallets/wallets.controller';
import { PointController } from 'src/point/point.controller';
import { TrackingLivenessController } from './tracking-liveness/tracking-liveness.controller';
import { WithdrawController } from 'src/withdraw/withdraw.controller';
import { AdminController } from './admin.controller';
import {
  ADMIN_NATIVE_WRITE_APPROVALS,
  ADMIN_NATIVE_WRITE_CAPABILITIES,
  ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG,
  ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
  configuredAdminNativeWriteCapabilities,
  isAdminNativeWriteCapabilityApproved,
} from './admin-native-write-capability';
import { ADMIN_NATIVE_WRITES_FLAG } from './session/admin-native-session';

/**
 * Control 2 of the four that gate a native admin write: the handler declares a
 * capability through Nest metadata.
 *
 * Declaring is deliberately inert on its own. These tests exist to pin that: a
 * declaration names a route as a CANDIDATE for native use and nothing more. The
 * gate still needs the global switch, a committed approval, and the environment
 * allowlist.
 */
const capabilityOn = (controller: unknown, method: string): unknown => {
  const proto = (controller as { prototype: Record<string, unknown> })
    .prototype;
  return Reflect.getMetadata(
    ADMIN_NATIVE_WRITE_CAPABILITY_KEY,
    proto[method] as object,
  );
};

const declaredCapabilities = (): string[] =>
  Object.values(ADMIN_NATIVE_WRITE_CAPABILITIES);

describe('native admin write capability declarations', () => {
  it('declares a capability on each money-path write the native app calls', () => {
    expect(capabilityOn(WalletsController, 'resolveCashbackRequest')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.CASHBACK_RESOLVE,
    );
    expect(capabilityOn(PointController, 'adminCreatePoint')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.POINT_GRANT,
    );
    expect(capabilityOn(TrackingLivenessController, 'probe')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
    expect(capabilityOn(TrackingLivenessController, 'catalogProbe')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
    expect(capabilityOn(TrackingLivenessController, 'relink')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
    expect(capabilityOn(TrackingLivenessController, 'relinkScan')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
    expect(capabilityOn(TrackingLivenessController, 'unhide')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
    expect(capabilityOn(TrackingLivenessController, 'clearOverride')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
    expect(capabilityOn(TrackingLivenessController, 'catalogSync')).toBe(
      ADMIN_NATIVE_WRITE_CAPABILITIES.TRACKING_LIVENESS_WRITE,
    );
  });

  it('DOES NOT open the gate — approvals is still empty', () => {
    // The whole point is that this is safe to land before a parallel run. Even
    // with the emergency switch on and the environment naming every declared
    // capability, the missing approval keeps each one refused, so a native
    // session still receives 403.
    const env = {
      [ADMIN_NATIVE_WRITES_FLAG]: 'true',
      [ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG]: declaredCapabilities().join(','),
    };
    for (const capability of declaredCapabilities()) {
      expect(isAdminNativeWriteCapabilityApproved(capability, { env })).toBe(
        false,
      );
    }
    expect(ADMIN_NATIVE_WRITE_APPROVALS).toEqual([]);
  });

  it('leaves every capability name usable in the comma-separated allowlist', () => {
    // The environment flag splits on commas and trims. A name carrying a comma
    // or a space could never be matched by control 4, so the capability would
    // be permanently unapprovable — and would read as a config problem.
    const configured = configuredAdminNativeWriteCapabilities({
      [ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG]: declaredCapabilities().join(','),
    });
    for (const capability of declaredCapabilities()) {
      expect(capability).toMatch(
        /^[a-z0-9]+(?:_[a-z0-9]+)*(?:\.[a-z0-9]+(?:_[a-z0-9]+)*)+$/,
      );
      expect(configured.has(capability)).toBe(true);
    }
    expect(new Set(declaredCapabilities()).size).toBe(
      declaredCapabilities().length,
    );
  });

  it('never approves a capability that no handler declares', () => {
    // A typo between the approval artifact and the handler would leave the
    // screen refused forever while the artifact claims it was reviewed.
    for (const approval of ADMIN_NATIVE_WRITE_APPROVALS) {
      expect(declaredCapabilities()).toContain(approval.capability);
    }
  });

  it('leaves the other value-minting writes undeclared and therefore refused', () => {
    // Declaring asserts that a native parallel run is INTENDED for that route.
    // These mint or move money and have no native screen, so an accidental
    // declaration would widen the native surface silently.
    expect(capabilityOn(WalletsController, 'adjust')).toBeUndefined();
    expect(capabilityOn(WalletsController, 'freeze')).toBeUndefined();
    expect(capabilityOn(AdminController, 'addConversion')).toBeUndefined();
    expect(
      capabilityOn(WithdrawController, 'createConversionReward'),
    ).toBeUndefined();
  });
});
