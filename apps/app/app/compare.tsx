import { useLocalSearchParams } from "expo-router";

import { CustomerCompareScreen } from "@mobile/screens/CustomerCompareScreen";

function firstParam(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export default function CompareRoute() {
  const params = useLocalSearchParams<{ shop?: string | string[] }>();
  return <CustomerCompareScreen shopId={firstParam(params.shop)} />;
}
