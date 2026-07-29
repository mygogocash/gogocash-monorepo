import {
  ADMIN_NOTIFICATION_KEY_PATTERN as CONTRACT_PATTERN,
  ADMIN_NOTIFICATION_KINDS,
  isAdminNotificationKey,
} from '@gogocash/contracts';

import {
  ADMIN_NOTIFICATION_KEY_PATTERN as API_PATTERN,
  formatAdminNotificationKey,
  parseAdminNotificationKey,
} from './admin-notification-key';

/**
 * The API duplicates the key regex instead of importing the contract value,
 * because it consumes `@gogocash/contracts` for TYPES only and must not take a
 * runtime dependency on it. This file is the fence that keeps the two identical —
 * same convention as `withdraw/guest-aff-sub.contract-parity.spec.ts`.
 */
describe('admin notification key contract parity', () => {
  it('uses the same pattern source as the shared contract', () => {
    expect(API_PATTERN.source).toBe(CONTRACT_PATTERN.source);
    expect(API_PATTERN.flags).toBe(CONTRACT_PATTERN.flags);
  });

  it('round-trips every declared kind', () => {
    const entityId = '507f1f77bcf86cd799439011';

    for (const kind of ADMIN_NOTIFICATION_KINDS) {
      const key = formatAdminNotificationKey(kind, entityId);

      // Formatted keys must satisfy the contract's own predicate, or the frontend
      // would reject keys the API just produced.
      expect(isAdminNotificationKey(key)).toBe(true);
      expect(parseAdminNotificationKey(key)).toEqual({ kind, entityId });
    }
  });

  it('gives each kind a distinct prefix, so the two id spaces cannot collide', () => {
    const entityId = '507f1f77bcf86cd799439011';
    const keys = ADMIN_NOTIFICATION_KINDS.map((kind) =>
      formatAdminNotificationKey(kind, entityId),
    );

    expect(new Set(keys).size).toBe(ADMIN_NOTIFICATION_KINDS.length);
  });

  it.each([
    ['a bare id', '507f1f77bcf86cd799439011'],
    ['an unknown prefix', 'x:507f1f77bcf86cd799439011'],
    ['a short id', 'w:507f1f77bcf86cd7994390'],
    ['uppercase hex', 'w:507F1F77BCF86CD799439011'],
    ['a mongo operator', 'w:$ne'],
    ['an empty string', ''],
  ])('rejects %s', (_label, value) => {
    expect(parseAdminNotificationKey(value)).toBeNull();
    expect(isAdminNotificationKey(value)).toBe(false);
  });

  it.each([[null], [undefined], [42], [{}], [['w:507f1f77bcf86cd799439011']]])(
    'rejects the non-string %p without throwing',
    (value) => {
      expect(parseAdminNotificationKey(value)).toBeNull();
    },
  );
});
