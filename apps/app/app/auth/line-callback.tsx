import { useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { captureLineAuthReturnHref } from "@mobile/auth/lineLogin";
import { isLineProofIntent } from "@mobile/auth/lineProofFlow";
import { CustomerLineAuthCallbackScreen } from "@mobile/screens/CustomerLineAuthCallbackScreen";
import { CustomerLineProofCallbackScreen } from "@mobile/screens/CustomerLineProofCallbackScreen";

// Capture LIFF/OAuth return params at module evaluation, before React effects
// or Expo Router can strip unknown search params from the address bar. What the
// capture returns is also the one fact the proof return needs, read once and
// held in memory: whether this document ARRIVED with LIFF return parameters.
const ARRIVED_WITH_RETURN_PARAMS = captureLineAuthReturnHref() !== null;

export default function LineAuthCallbackRoute() {
  const params = useLocalSearchParams<{
    intent?: string | string[];
    liffRedirectUri?: string | string[];
  }>();
  const origin = typeof window === "undefined" ? "" : window.location.origin;

  // #3670 s3c-1: a "confirm it's you with LINE" return has its own page, so the
  // sign-in and link screen stays as it is. Web only: LINE's phone apps confirm
  // in process and never come back through this route.
  if (Platform.OS === "web" && isLineProofIntent(params, origin)) {
    return (
      <CustomerLineProofCallbackScreen
        arrivedWithReturnParams={ARRIVED_WITH_RETURN_PARAMS}
      />
    );
  }
  return <CustomerLineAuthCallbackScreen />;
}
