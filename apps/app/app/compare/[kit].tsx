import { useLocalSearchParams } from "expo-router";

import { CustomerCompareKitScreen } from "@mobile/screens/CustomerCompareKitScreen";

export default function CompareKitRoute() {
  const params = useLocalSearchParams<{ kit?: string | string[] }>();
  const kitSlug = typeof params.kit === "string" ? params.kit : "";
  return <CustomerCompareKitScreen kitSlug={kitSlug} />;
}
