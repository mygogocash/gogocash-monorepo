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

  /**
   * Stuck reservations are keyed by a sha256 of their identity, not by an
   * ObjectId — 64 hex characters rather than 24. The rule accepts both lengths
   * and nothing else: this key is accepted FROM the client on mark-read and
   * written into the shared read-state collection, so a loose pattern here is
   * an injection surface, not a convenience.
   */
  it('accepts both id shapes and rejects everything else', () => {
    const objectId = '507f1f77bcf86cd799439011';
    const sha256 = 'a'.repeat(64);

    expect(isAdminNotificationKey(`w:${objectId}`)).toBe(true);
    expect(isAdminNotificationKey(`s:${sha256}`)).toBe(true);

    // Wrong length, wrong charset, wrong shape, and the classic injections.
    for (const bad of [
      `w:${'a'.repeat(23)}`,
      `w:${'a'.repeat(25)}`,
      `w:${'a'.repeat(63)}`,
      `w:${'A'.repeat(24)}`,
      `w:${'g'.repeat(24)}`,
      `W:${objectId}`,
      `:${objectId}`,
      objectId,
      `w:${objectId} `,
      `w:${objectId}\nw:${objectId}`,
      `w:${objectId}'; drop`,
      `{"$ne":null}`,
    ]) {
      expect(isAdminNotificationKey(bad)).toBe(false);
    }
  });

  /** A 64-hex key round-trips as its own kind, not as a truncated ObjectId. */
  it('round-trips a stuck-reservation key', () => {
    const sha256 = 'b'.repeat(64);
    const key = formatAdminNotificationKey(
      'affiliate_reservation_stuck',
      sha256,
    );

    expect(isAdminNotificationKey(key)).toBe(true);
    expect(parseAdminNotificationKey(key)).toEqual({
      kind: 'affiliate_reservation_stuck',
      entityId: sha256,
    });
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
