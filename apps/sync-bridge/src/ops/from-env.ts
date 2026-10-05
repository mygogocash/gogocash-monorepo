/**
 * Builds the optional operations ports from the environment:
 * SYNC_BRIDGE_PAGE_URL gives the paging webhook (`alerts`) and
 * SYNC_BRIDGE_DEADMAN_URL the dead-man heartbeat (`heartbeat`). The forward
 * bridge reads only those two. A port is present only when its URL is set;
 * an unset or blank variable leaves the key out rather than setting it to
 * undefined.
 *
 * The reverse mirror (`service: "reverse"`, src/reverse/service.ts) runs as a
 * service of its own, so its dead-man is a check of its own:
 * SYNC_BRIDGE_REVERSE_DEADMAN_URL, and SYNC_BRIDGE_DEADMAN_URL is not read.
 * One check pinged by both services would stay green on the forward bridge's
 * pings while the reverse mirror stalled, so a reverse URL equal to a
 * forward one set in the same environment is refused. Pages share
 * SYNC_BRIDGE_PAGE_URL: a page is pushed, so sharing the route hides nothing.
 *
 * Throws OpsConfigError for a URL that is not a URL or not https, so the CLI
 * refuses to start rather than running without the pages it was configured
 * for. Nothing is sent while building.
 */
import { OpsConfigError, parseCredentialUrl, type CredentialUrl } from "./credential-url.ts";
import { createDeadman } from "./deadman.ts";
import { createWebhookAlertSink } from "./pager.ts";
import type { AlertSink, Heartbeat, Report } from "./types.ts";

export interface Ops {
  readonly alerts?: AlertSink;
  readonly heartbeat?: Heartbeat;
}

const FORWARD_DEADMAN_ENV = "SYNC_BRIDGE_DEADMAN_URL";
const REVERSE_DEADMAN_ENV = "SYNC_BRIDGE_REVERSE_DEADMAN_URL";

/**
 * The reverse dead-man URL. parseCredentialUrl names the forward variable in
 * its messages, so a refusal is re-raised naming the variable that was read;
 * the messages carry the variable and the rule only, never the value.
 */
function reverseDeadmanUrl(env: Readonly<Record<string, string | undefined>>): CredentialUrl | null {
  let url: CredentialUrl | null;
  try {
    url = parseCredentialUrl(env[REVERSE_DEADMAN_ENV], "deadman");
  } catch (error) {
    if (!(error instanceof OpsConfigError)) throw error;
    throw new OpsConfigError(error.code, error.message.replace(FORWARD_DEADMAN_ENV, REVERSE_DEADMAN_ENV));
  }
  if (url === null) return null;
  let forward: CredentialUrl | null = null;
  try {
    forward = parseCredentialUrl(env[FORWARD_DEADMAN_ENV], "deadman");
  } catch {
    // The reverse service never uses the forward URL; only an equal one matters.
  }
  if (forward !== null && forward.href === url.href) {
    throw new OpsConfigError(
      "DEADMAN_URL_INVALID",
      `${REVERSE_DEADMAN_ENV} names the same dead-man check as ${FORWARD_DEADMAN_ENV}; the forward bridge's pings would hide a stalled reverse mirror, so give it a check of its own`,
    );
  }
  return url;
}

export function opsFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  deps: { readonly fetch: typeof fetch; readonly now: () => Date; readonly report: Report },
  options: { readonly service?: "forward" | "reverse" } = {},
): Ops {
  const pageUrl = parseCredentialUrl(env.SYNC_BRIDGE_PAGE_URL, "page");
  const deadmanUrl = options.service === "reverse" ? reverseDeadmanUrl(env) : parseCredentialUrl(env[FORWARD_DEADMAN_ENV], "deadman");
  return {
    ...(pageUrl === null ? {} : { alerts: createWebhookAlertSink({ url: pageUrl, fetch: deps.fetch, now: deps.now, report: deps.report }) }),
    // The interval is measured on the monotonic clock, so a wall-clock step
    // can neither silence the heartbeat nor double its rate.
    ...(deadmanUrl === null
      ? {}
      : { heartbeat: createDeadman({ url: deadmanUrl, fetch: deps.fetch, now: () => performance.now(), report: deps.report }) }),
  };
}
