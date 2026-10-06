/**
 * The vendor-neutral paging hook (plan §7.3 and §7.5): one JSON POST per
 * alert to SYNC_BRIDGE_PAGE_URL, which the operator points at whatever
 * receives pages. No paging vendor is named here; choosing one is a Gate-1
 * item.
 *
 * The body is exactly {source, kind, code, ns, at}. It carries a fixed kind,
 * a value-free code and a namespace, never a document value or a message: a
 * code outside the code shape is sent as 'unprintable-code', a namespace
 * outside the namespace shape as null, and an alert of an unknown kind is
 * dropped and reported. send() waits at most about timeoutMs and never
 * rejects; a delivery failure is reported as one value-free line.
 */
import { postToCredentialUrl, type CredentialUrl } from "./credential-url.ts";
import type { Alert, AlertKind, AlertSink, Report } from "./types.ts";

const KINDS: ReadonlySet<AlertKind> = new Set<AlertKind>([
  "halt",
  "reseed-required",
  "route-c-stale",
  "image-rebuilt",
  "halt-cleared",
  "margin-low",
  "lag-high",
  "images-missing",
  "collection-created",
  "index-drift",
  "reverse.stray-write",
  "reverse.lost-write",
]);
/** The same shapes src/main.ts prints: anything else could carry a value. */
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const DEFAULT_TIMEOUT_MS = 5_000;

function errorName(error: unknown): string {
  const name = typeof error === "object" && error !== null ? (error as { name?: unknown }).name : undefined;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : "unexpected-error";
}

export function createWebhookAlertSink(options: {
  readonly url: CredentialUrl;
  readonly fetch: typeof fetch;
  readonly now: () => Date;
  readonly timeoutMs?: number;
  readonly report: Report;
}): AlertSink {
  const { url, fetch, now, report } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const safeReport = (line: string): void => {
    try {
      report(line);
    } catch {
      // A broken reporter must not turn a page into a crash.
    }
  };

  return {
    async send(alert: Alert): Promise<void> {
      try {
        const kind: unknown = (alert as { kind?: unknown } | null)?.kind;
        if (typeof kind !== "string" || !KINDS.has(kind as AlertKind)) {
          safeReport("page dropped: unknown alert kind");
          return;
        }
        const code = typeof alert.code === "string" && CODE.test(alert.code) ? alert.code : "unprintable-code";
        const ns = typeof alert.ns === "string" && NAMESPACE.test(alert.ns) ? alert.ns : null;
        const body = JSON.stringify({ source: "sync-bridge", kind, code, ns, at: now().toISOString() });
        const result = await postToCredentialUrl(url, { body, contentType: "application/json" }, { fetch, timeoutMs });
        if (!result.ok) safeReport(`page not delivered (${kind} ${code}): ${result.code}`);
      } catch (error) {
        safeReport(`page not delivered: ${errorName(error)}`);
      }
    },
  };
}
