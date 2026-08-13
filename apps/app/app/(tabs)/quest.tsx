import { ObserveInteractiveMarker } from "expo-observe";

import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

export default function QuestRoute() {
  return (
    <>
      <CustomerQuestScreen />
      {/* EAS Observe TTI: the quest screen renders progressively — QuestTaskResourceState
          sits INLINE beside the task rows rather than replacing the screen, and the panel
          chrome paints immediately. So mount is the interactive moment, not catalog
          readiness. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
