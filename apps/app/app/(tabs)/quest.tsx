import { ObserveInteractiveMarker } from "expo-observe";
import { useMemo } from "react";
import { useRouter } from "expo-router";

import { useLocale } from "@mobile/i18n/LocaleProvider";
import {
  useLiveQuests,
  useQuestCardRanks,
} from "@mobile/quest/questListResource";
import { CustomerQuestListScreen } from "@mobile/screens/CustomerQuestListScreen";
import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

export default function QuestRoute() {
  const router = useRouter();
  const { locale } = useLocale();
  const { cards, status, refresh } = useLiveQuests(locale);
  const questIds = useMemo(() => cards.map((card) => card.questId), [cards]);
  const rankByQuestId = useQuestCardRanks(questIds);

  /**
   * The chooser appears ONLY once the server has confirmed more than one live
   * quest. Every other state — loading, fixtures/design builds, an error, a
   * single quest — opens the quest page directly, exactly as the tab has always
   * done.
   *
   * Deliberately not `questTabDestination(cards)`, which also has an "empty"
   * answer: an empty list is indistinguishable from a list that has not
   * arrived, and swapping the tab everyone opens daily for an empty state on a
   * failed request would be a regression dressed as a feature.
   */
  const showChooser = status === "ready" && cards.length > 1;

  return (
    <>
      {showChooser ? (
        <CustomerQuestListScreen
          cards={cards}
          onOpenQuest={(questId) => router.push(`/quest/${questId}`)}
          onRefresh={refresh}
          rankByQuestId={rankByQuestId}
        />
      ) : (
        <CustomerQuestScreen />
      )}
      {/* EAS Observe TTI: the quest screen renders progressively — QuestTaskResourceState
          sits INLINE beside the task rows rather than replacing the screen, and the panel
          chrome paints immediately. So mount is the interactive moment, not catalog
          readiness. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
