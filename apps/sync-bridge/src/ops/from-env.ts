/**
 * Builds the optional operations ports from the environment:
 * SYNC_BRIDGE_PAGE_URL gives the paging webhook (`alerts`) and
 * SYNC_BRIDGE_DEADMAN_URL the dead-man heartbeat (`heartbeat`). Only those two
 * variables are read. A port is present only when its URL is set; an unset or
 * blank variable leaves the key out rather than setting it to undefined.
 *
 * Throws OpsConfigError for a URL that is not a URL or not https, so the CLI
 * refuses to start rather than running without the pages it was configured
 * for. Nothing is sent while building.
 */
import { parseCredentialUrl } from "./credential-url.ts";
import { createDeadman } from "./deadman.ts";
import { createWebhookAlertSink } from "./pager.ts";
import type { AlertSink, Heartbeat, Report } from "./types.ts";

export interface Ops {
  readonly alerts?: AlertSink;
  readonly heartbeat?: Heartbeat;
}

export function opsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  deps: { readonly fetch: typeof fetch; readonly now: () => Date; readonly report: Report },
): Ops {
  const pageUrl = parseCredentialUrl(env.SYNC_BRIDGE_PAGE_URL, "page");
  const deadmanUrl = parseCredentialUrl(env.SYNC_BRIDGE_DEADMAN_URL, "deadman");
  return {
    ...(pageUrl === null ? {} : { alerts: createWebhookAlertSink({ url: pageUrl, fetch: deps.fetch, now: deps.now, report: deps.report }) }),
    // The interval is measured on the monotonic clock, so a wall-clock step
    // can neither silence the heartbeat nor double its rate.
    ...(deadmanUrl === null
      ? {}
      : { heartbeat: createDeadman({ url: deadmanUrl, fetch: deps.fetch, now: () => performance.now(), report: deps.report }) }),
  };
}
