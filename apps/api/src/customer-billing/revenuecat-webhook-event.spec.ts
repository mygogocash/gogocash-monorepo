import { parseRevenueCatWebhookEvent } from './revenuecat-webhook-event';

describe('parseRevenueCatWebhookEvent', () => {
  it('uses event.id for idempotency and searches current, original, and aliases', () => {
    expect(
      parseRevenueCatWebhookEvent({
        api_version: '1.0',
        event: {
          id: 'event-1',
          type: 'RENEWAL',
          app_user_id: 'user-current',
          original_app_user_id: 'user-original',
          aliases: ['user-alias', 'user-current'],
          future_field: { is_allowed: true },
        },
      }),
    ).toEqual({
      appUserIds: ['user-current', 'user-original', 'user-alias'],
      eventId: 'event-1',
      eventType: 'RENEWAL',
    });
  });

  it('extracts both sides of a RevenueCat transfer event', () => {
    expect(
      parseRevenueCatWebhookEvent({
        api_version: '1.0',
        event: {
          id: 'transfer-1',
          type: 'TRANSFER',
          transferred_from: ['source-user'],
          transferred_to: ['destination-user'],
        },
      }),
    ).toEqual({
      appUserIds: ['source-user', 'destination-user'],
      eventId: 'transfer-1',
      eventType: 'TRANSFER',
    });
  });

  it('rejects missing identifiers and oversized strings at the boundary', () => {
    expect(() =>
      parseRevenueCatWebhookEvent({ event: { type: 'RENEWAL' } }),
    ).toThrow('event.id');
    expect(() =>
      parseRevenueCatWebhookEvent({
        event: {
          id: 'event-1',
          type: 'R'.repeat(129),
          app_user_id: 'member-1',
        },
      }),
    ).toThrow('event.type');
  });
});
