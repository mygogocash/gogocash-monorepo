import { Redirect, useLocalSearchParams } from "expo-router";

import { questSmartLinkHref } from "@mobile/navigation/smartLinkRoutes";

/**
 * Quest smart link opened in the app (universal link): straight to the quest,
 * every query parameter kept. On the web nginx serves `/q/` from the API's
 * link preview page instead, which redirects to the same place.
 */
export default function QuestSmartLinkRoute() {
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  return <Redirect href={questSmartLinkHref(params) as never} />;
}
