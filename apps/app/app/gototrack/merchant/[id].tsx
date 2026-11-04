import { useLocalSearchParams } from "expo-router";

import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerGoGoTrackScreen } from "@mobile/screens/CustomerGoGoTrackScreen";

export default function GoGoTrackMerchantRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();

  return (
    <CustomerGoGoTrackScreen
      merchantId={normalizeRouteParam(id)}
      mode="merchant"
    />
  );
}
