import { AFFILIATE_NETWORKS } from "@/data/affiliateNetworks";

/**
 * Known partner tracking-redirect hosts, mirrored from the API's trusted
 * authorities so the admin can identify a pasted tracking URL's network without
 * a round-trip:
 *   - Involve   → apps/api/src/affiliate/tracking-link-authority.ts (invl.me, invol.co)
 *   - AccessTrade → apps/api/src/accesstrade/accesstrade.provider.ts
 *   - Optimise  → apps/api/src/optimise/optimise.provider.ts
 *
 * Keep in sync with those lists. Env-configured hosts (`*_TRACKING_HOSTS`) are
 * intentionally NOT mirrored here — an unrecognised host is not an error, it
 * just returns `unrecognized` and the admin picks the partner manually, so a
 * brand-new partner never needs a code change to be pasteable.
 */
const NETWORK_TRACKING_HOSTS: Record<string, readonly string[]> = {
  involve_asia: ["invl.me", "invol.co"],
  accesstrade: [
    "atth.me",
    "accesstrade.in.th",
    "accesstrade.co.id",
    "asean-accesstrade.net",
  ],
  optimise: ["omgt1.com", "omguk.com", "omgrefer.com"],
  impact: ["sjv.io", "pxf.io", "7eer.net", "evyy.net", "impact.com"],
};

export type TrackingUrlInspection =
  | { status: "empty" }
  | { status: "invalid" }
  | {
      status: "recognized";
      networkId: string;
      networkName: string;
      host: string;
    }
  | { status: "unrecognized"; host: string };

function networkName(networkId: string): string {
  return AFFILIATE_NETWORKS.find((n) => n.id === networkId)?.name ?? networkId;
}

/**
 * Classify a pasted affiliate tracking URL for inline admin feedback. Mirrors
 * the API's `safeTrackingUrlOrNull` shape check (absolute http(s), no embedded
 * credentials) so the admin sees the same verdict the write path will enforce,
 * then matches the host against the known-network authorities (exact host or
 * subdomain, `www.` stripped — the same rule the API uses).
 */
export function inspectTrackingUrl(raw: string): TrackingUrlInspection {
  const trimmed = raw.trim();
  if (!trimmed) return { status: "empty" };

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { status: "invalid" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { status: "invalid" };
  }
  if (url.username || url.password) {
    return { status: "invalid" };
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  for (const [networkId, hosts] of Object.entries(NETWORK_TRACKING_HOSTS)) {
    if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
      return {
        status: "recognized",
        networkId,
        networkName: networkName(networkId),
        host,
      };
    }
  }
  return { status: "unrecognized", host };
}
