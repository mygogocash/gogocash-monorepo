import type {
  ReadableSpan,
  Span,
  SpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { sanitiseLogUrl } from '../common/sanitise-log-url';

/**
 * Span attributes that auto-instrumentation fills with a raw URL or query
 * string. instrumentation-http writes `url.query` on SERVER spans (its own
 * redaction covers only a few AWS/GCS signature names), instrumentation-
 * nestjs-core writes `url.full = req.originalUrl`, the http and undici client
 * spans write `url.full` / `url.query` for outgoing calls, and `http.target` /
 * `http.url` are the pre-stable names any instrumentation may still emit.
 */
const QUERY_BEARING_ATTRIBUTES = [
  'url.full',
  'url.query',
  'http.target',
  'http.url',
] as const;

/**
 * The attribute value with every query-string VALUE replaced, names kept.
 * Same rule as the log redaction, for the same reason: the Involve,
 * Accesstrade and Optimise postbacks authenticate with `?token=<shared
 * secret>`, and a name-based denylist fails the next time a secret arrives
 * under an unlisted name.
 */
export function redactQueryBearingAttribute(
  key: string,
  value: string,
): string {
  // `url.query` is the bare query (`a=1&b=2`) on server spans and the
  // `?`-prefixed search on undici client spans; every other key is a URL.
  if (key === 'url.query' && !value.startsWith('?')) {
    return sanitiseLogUrl(`?${value}`).slice(1);
  }
  return sanitiseLogUrl(value);
}

function redactSpan(span: Span): void {
  for (const key of QUERY_BEARING_ATTRIBUTES) {
    const value = span.attributes[key];
    if (typeof value !== 'string') continue;
    const redacted = redactQueryBearingAttribute(key, value);
    if (redacted !== value) span.setAttribute(key, redacted);
  }
}

/**
 * Keeps query-string values out of every exported span. Must be registered
 * before the exporting processor.
 *
 * `onEnding` is the hook that matters: the SDK (2.12) calls it while the span
 * is still writable and after the instrumentation has set its last attribute,
 * and `onEnd` is too late to change anything. `onStart` repeats the work for
 * the attributes set at span creation, which is where all three emitters put
 * them, so they stay covered even if a future SDK drops the experimental
 * `onEnding`.
 */
export class QueryRedactingSpanProcessor implements SpanProcessor {
  onStart(span: Span): void {
    redactSpan(span);
  }

  onEnding(span: Span): void {
    redactSpan(span);
  }

  onEnd(_span: ReadableSpan): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
