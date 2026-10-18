/**
 * Origin of the customer app (Expo web), without a trailing slash.
 *
 * One reader for every public hop that sends a visitor on to the app —
 * `GET /go/:code` and the `/share/*` smart links — so the two can never point
 * at different apps.
 */
export function customerAppOrigin(): string {
  const raw =
    process.env.CUSTOMER_FRONTEND_URL?.trim() ||
    process.env.CUSTOMER_APP_URL?.trim() ||
    process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ||
    'https://app.gogocash.co';
  return raw.replace(/\/+$/, '');
}
