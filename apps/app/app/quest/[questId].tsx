import { useLocalSearchParams } from "expo-router";

import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

/**
 * One named quest, opened from the quest chooser.
 *
 * Same page as the Quest tab — every quest shares it — told which quest it is
 * showing. Without the id the page falls back to asking for "the quest that is
 * open", which the server pins to GoGoQuest, and a sponsor quest would render
 * the monthly campaign's window, tasks and leaderboard under its own banner.
 */
export default function QuestByIdRoute() {
  const { questId } = useLocalSearchParams<{ questId?: string }>();

  return <CustomerQuestScreen questId={normalizeRouteParam(questId)} />;
}
