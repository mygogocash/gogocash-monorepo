export const FLOATING_WIDGET_ENABLED_ENV = 'FLOATING_WIDGET_ENABLED';

/**
 * v2 Home floating widget ships dark. Only the literal `"1"` serves a widget
 * from `GET /floating-widget`; anything else answers `{ widget: null }`, which
 * hides the bubble. Read per request so flipping the env needs no new image.
 * The admin routes are NOT gated: operators seed widgets while it is off.
 */
export function isFloatingWidgetEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[FLOATING_WIDGET_ENABLED_ENV] === '1';
}
