import type { NotificationDeliveryPort } from './notification-delivery.port';
import type {
  NotificationPreferencePort,
  NotificationPreferenceRow,
} from './notification-preference.port';

/**
 * Test doubles for the two ports `NotificationService` writes and reads
 * through (#6400 Part 20). Every method is a `jest.fn` that answers the
 * common case: a claim is won, the activity row is written, the settle finds
 * its row. A spec overrides one answer where the case needs another.
 */
export type FakeDeliveryPort = {
  claimOccurrence: jest.Mock;
  recordActivity: jest.Mock;
  recordUndeliverableSkip: jest.Mock;
  settleAfterSend: jest.Mock;
};

export function fakeDeliveryPort(): FakeDeliveryPort {
  return {
    claimOccurrence: jest.fn().mockResolvedValue('claimed'),
    recordActivity: jest.fn().mockResolvedValue('written'),
    recordUndeliverableSkip: jest.fn().mockResolvedValue('written'),
    settleAfterSend: jest.fn().mockResolvedValue('applied'),
  };
}

export function asDeliveryPort(
  fake: FakeDeliveryPort,
): NotificationDeliveryPort {
  return fake as unknown as NotificationDeliveryPort;
}

export type FakePreferencePort = { findByUser: jest.Mock };

/** `findByUser` answers the row given (or null), whichever member is asked for. */
export function fakePreferencePort(
  row: Partial<NotificationPreferenceRow> | null,
): FakePreferencePort {
  return { findByUser: jest.fn().mockResolvedValue(row) };
}

export function asPreferencePort(
  fake: FakePreferencePort,
): NotificationPreferencePort {
  return fake as unknown as NotificationPreferencePort;
}
