/**
 * Web autocapture sends the clicked element's text ($el_text, and the
 * `text="…"` parts of $elements_chain). A control that DISPLAYS a pasted
 * link — the v2 GoGoLink paste field shows it as text inside a button — would
 * ship that destination URL to PostHog, and analytics never carry destination
 * URLs (activation rule). Redacting here protects every surface, including
 * ones written later, instead of trusting each component to opt out.
 *
 * Only `$autocapture` is touched; explicit events are typed by
 * @gogocash/analytics-schema and already keep URLs out.
 */

const REDACTED = "[link]";

/** Scheme or www URLs, and bare host/path strings such as "shopee.co.th/abc". */
const URL_LIKE =
  /\b(?:https?:\/\/|www\.)[^\s"'<>]+|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+\.[a-z]{2,}\/[^\s"'<>]*|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.[a-z]{2,}\/[^\s"'<>]+/gi;

export function redactUrlText(value: string): string {
  return value.replace(URL_LIKE, REDACTED);
}

type AutocaptureElement = Record<string, unknown> & { $el_text?: unknown };

export function redactAutocaptureUrls<
  T extends { event?: string; properties?: Record<string, unknown> },
>(event: T | null): T | null {
  if (!event || event.event !== "$autocapture" || !event.properties) return event;
  const properties = { ...event.properties };
  if (typeof properties.$el_text === "string") {
    properties.$el_text = redactUrlText(properties.$el_text);
  }
  if (typeof properties.$elements_chain === "string") {
    properties.$elements_chain = redactUrlText(properties.$elements_chain);
  }
  if (Array.isArray(properties.$elements)) {
    properties.$elements = (properties.$elements as AutocaptureElement[]).map((element) =>
      element && typeof element.$el_text === "string"
        ? { ...element, $el_text: redactUrlText(element.$el_text) }
        : element,
    );
  }
  return { ...event, properties };
}
