import { View } from "react-native";

import { SponsoredMissionCard } from "@mobile/components/SponsoredMissionCard";
import {
  isSponsorKillAllEnabled,
  isSponsorMvpEEnabled,
} from "@mobile/config/featureFlags";
import { useLiveSponsoredMissions } from "@mobile/quest/sponsoredMissionsResource";

/**
 * Quest-board SponsoredMission rail (#2465). Hidden unless the fail-closed
 * EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E flag is on. Does not conflate with prize
 * quest_type "sponsor".
 */
export function SponsoredMissionsSection() {
  if (!isSponsorMvpEEnabled() || isSponsorKillAllEnabled()) {
    return null;
  }

  return <SponsoredMissionsSectionInner />;
}

function SponsoredMissionsSectionInner() {
  const { data } = useLiveSponsoredMissions();
  const missions = data ?? [];
  if (missions.length === 0) return null;

  return (
    <View>
      {missions.map((mission) => (
        <SponsoredMissionCard key={mission.id} mission={mission} />
      ))}
    </View>
  );
}
