import { ObserveInteractiveMarker } from "expo-observe";
import { useMemo } from "react";
import { useRouter } from "expo-router";

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useCopy } from "@mobile/i18n/useCopy";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { questTabView } from "@mobile/quest/questListMapper";
import {
  useLiveQuests,
  useQuestCardRanks,
} from "@mobile/quest/questListResource";
import { CustomerQuestListScreen } from "@mobile/screens/CustomerQuestListScreen";
import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

export default function QuestRoute() {
  const router = useRouter();
  const tc = useCopy();
  const { locale } = useLocale();
  const { cards, status, refresh } = useLiveQuests(locale);
  const questIds = useMemo(() => cards.map((card) => card.questId), [cards]);
  const rankByQuestId = useQuestCardRanks(questIds);

  /**
   * What the tab paints, decided in one place — see `questTabView`.
   *
   * The tab used to mount the quest page immediately and swap to the chooser
   * when the list arrived, which flashed the wrong screen for a beat every time
   * two quests were live. It now waits, and only while it is waiting: a design
   * build, a failed request, a signed-out reader and a single live quest all
   * open the quest page exactly as they always have.
   */
  const view = questTabView(status, cards);

  return (
    <>
      {view.kind === "loading" ? (
        <AccountPageShell activeRouteId="quest" title={tc("Quest")}>
          <CustomerRouteState embedded variant="loading" />
        </AccountPageShell>
      ) : view.kind === "list" ? (
        <CustomerQuestListScreen
          cards={cards}
          onOpenQuest={(questId) => router.push(`/quest/${questId}`)}
          onRefresh={refresh}
          rankByQuestId={rankByQuestId}
        />
      ) : (
        <CustomerQuestScreen questId={view.questId} />
      )}
      {/* EAS Observe TTI: the quest screen renders progressively — QuestTaskResourceState
          sits INLINE beside the task rows rather than replacing the screen, and the panel
          chrome paints immediately. So mount is the interactive moment, not catalog
          readiness. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
