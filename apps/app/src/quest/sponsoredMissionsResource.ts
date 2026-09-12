import { useQuery } from "@tanstack/react-query";

import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";
import { isSponsorMvpEEnabled } from "@mobile/config/featureFlags";

export type LiveSponsoredMission = {
  id: string;
  title_th: string;
  title_en?: string;
  cta_label_th: string;
  creative_url: string;
  multiplier: number;
  link_code: string;
  placement: "quest_board";
};

type LiveSponsoredMissionsResponse = {
  missions?: LiveSponsoredMission[];
};

export const sponsoredMissionsLiveEndpoint = "/sponsor/missions/live";

export function mapLiveSponsoredMissions(
  body: unknown,
): LiveSponsoredMission[] {
  if (!body || typeof body !== "object") return [];
  const missions = (body as LiveSponsoredMissionsResponse).missions;
  if (!Array.isArray(missions)) return [];

  const rows: LiveSponsoredMission[] = [];
  for (const row of missions) {
    if (!row || typeof row !== "object") continue;
    const id = typeof row.id === "string" ? row.id.trim() : "";
    const titleTh = typeof row.title_th === "string" ? row.title_th.trim() : "";
    const cta =
      typeof row.cta_label_th === "string" ? row.cta_label_th.trim() : "";
    const creative =
      typeof row.creative_url === "string" ? row.creative_url.trim() : "";
    const code =
      typeof row.link_code === "string" ? row.link_code.trim() : "";
    const multiplier =
      typeof row.multiplier === "number" && Number.isFinite(row.multiplier)
        ? row.multiplier
        : NaN;
    if (!id || !titleTh || !cta || !creative || !code || !(multiplier >= 0)) {
      continue;
    }
    if (row.placement !== "quest_board") continue;
    rows.push({
      id,
      title_th: titleTh,
      title_en:
        typeof row.title_en === "string" && row.title_en.trim()
          ? row.title_en.trim()
          : undefined,
      cta_label_th: cta,
      creative_url: creative,
      multiplier,
      link_code: code,
      placement: "quest_board",
    });
  }
  return rows;
}

export function useLiveSponsoredMissions() {
  const enabled = isSponsorMvpEEnabled();
  const apiUrl = getMobileEnv().apiUrl;

  return useQuery({
    queryKey: ["sponsor", "missions", "live", apiUrl],
    enabled: enabled && Boolean(apiUrl),
    queryFn: async (): Promise<LiveSponsoredMission[]> => {
      const client = await getSharedMobileApiClient(apiUrl);
      if (!client) return [];
      const body = await client.get<unknown>(sponsoredMissionsLiveEndpoint);
      return mapLiveSponsoredMissions(body);
    },
    staleTime: 60_000,
  });
}
