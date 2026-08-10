export type RevenueCatWebhookEventIdentity = {
  appUserIds: string[];
  eventId: string;
  eventType: string;
};

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function boundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.length > maxLength) {
    throw new Error(
      `${field} must be a non-empty string up to ${maxLength} characters.`,
    );
  }
  return result;
}

export function parseRevenueCatWebhookEvent(
  payload: unknown,
): RevenueCatWebhookEventIdentity {
  const event = object(object(payload)?.event);
  if (!event) throw new Error('RevenueCat webhook event must be an object.');

  const eventId = boundedString(event.id, 'event.id', 255);
  const eventType = boundedString(event.type, 'event.type', 128);
  const rawAppUserIds = [
    event.app_user_id,
    event.original_app_user_id,
    ...(Array.isArray(event.aliases) ? event.aliases : []),
    ...(Array.isArray(event.transferred_from) ? event.transferred_from : []),
    ...(Array.isArray(event.transferred_to) ? event.transferred_to : []),
  ];
  const appUserIds: string[] = [];
  for (const raw of rawAppUserIds) {
    if (raw === undefined || raw === null || raw === '') continue;
    const candidate = boundedString(raw, 'event app user id', 255);
    if (!appUserIds.includes(candidate)) appUserIds.push(candidate);
  }
  if (appUserIds.length === 0) {
    throw new Error('RevenueCat webhook event has no app user identifier.');
  }

  return { appUserIds, eventId, eventType };
}
