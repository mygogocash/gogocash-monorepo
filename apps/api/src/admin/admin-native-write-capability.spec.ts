import {
  ADMIN_NATIVE_WRITE_APPROVALS,
  ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG,
  type AdminNativeWriteApproval,
  configuredAdminNativeWriteCapabilities,
  hasEnabledAdminNativeWriteCapability,
  isAdminNativeWriteCapabilityApproved,
} from './admin-native-write-capability';
import { ADMIN_NATIVE_WRITES_FLAG } from './session/admin-native-session';

const approval: AdminNativeWriteApproval = {
  capability: 'reward.create',
  screenRoute: '/reward',
  approvedAt: '2026-08-09T00:00:00.000Z',
  approvedBy: 'reviewer@example.test',
  evidence: 'test-only evidence',
};

describe('native admin write capability authorization', () => {
  it('ships with no committed approvals while the parallel-run list is empty', () => {
    expect(ADMIN_NATIVE_WRITE_APPROVALS).toEqual([]);
    expect(
      hasEnabledAdminNativeWriteCapability({
        env: {
          [ADMIN_NATIVE_WRITES_FLAG]: 'true',
          [ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG]: 'reward.create',
        },
      }),
    ).toBe(false);
  });

  it('requires the global switch, committed approval, and environment allowlist', () => {
    const base = {
      [ADMIN_NATIVE_WRITES_FLAG]: 'true',
      [ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG]: 'reward.create',
    };
    expect(
      isAdminNativeWriteCapabilityApproved('reward.create', {
        env: base,
        approvals: [approval],
      }),
    ).toBe(true);
    expect(
      isAdminNativeWriteCapabilityApproved('reward.create', {
        env: { ...base, [ADMIN_NATIVE_WRITES_FLAG]: 'false' },
        approvals: [approval],
      }),
    ).toBe(false);
    expect(
      isAdminNativeWriteCapabilityApproved('reward.create', {
        env: {
          ...base,
          [ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG]: 'catalog.update',
        },
        approvals: [approval],
      }),
    ).toBe(false);
    expect(
      isAdminNativeWriteCapabilityApproved('reward.create', {
        env: base,
        approvals: [],
      }),
    ).toBe(false);
  });

  it('parses an exact comma-separated allowlist without wildcard semantics', () => {
    const configured = configuredAdminNativeWriteCapabilities({
      [ADMIN_NATIVE_WRITE_CAPABILITIES_FLAG]:
        ' reward.create, catalog.update,*,reward.create ',
    });
    expect([...configured]).toEqual(['reward.create', 'catalog.update', '*']);
    expect(configured.has('withdraw.approve')).toBe(false);
  });
});
