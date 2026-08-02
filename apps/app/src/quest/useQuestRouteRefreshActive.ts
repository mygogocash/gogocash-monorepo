import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { AppState, Platform, type AppStateStatus } from "react-native";

/**
 * The Quest route can stay mounted underneath another Expo Router route. Keep
 * fast score polling active only when this route is focused and the customer
 * can actually see the app.
 */
export function useQuestRouteRefreshActive(): boolean {
  const [routeFocused, setRouteFocused] = useState(false);
  const [appVisible, setAppVisible] = useState(() => currentAppVisibility());

  useFocusEffect(
    useCallback(() => {
      setRouteFocused(true);
      return () => setRouteFocused(false);
    }, []),
  );

  useEffect(() => {
    if (Platform.OS === "web") {
      if (typeof document === "undefined") return;
      const onVisibilityChange = () => {
        setAppVisible(document.visibilityState === "visible");
      };
      onVisibilityChange();
      document.addEventListener("visibilitychange", onVisibilityChange);
      return () =>
        document.removeEventListener("visibilitychange", onVisibilityChange);
    }

    const subscription = AppState.addEventListener(
      "change",
      (nextState: AppStateStatus) => {
        setAppVisible(nextState === "active");
      },
    );
    return () => subscription.remove();
  }, []);

  return routeFocused && appVisible;
}

function currentAppVisibility(): boolean {
  if (Platform.OS === "web") {
    return (
      typeof document === "undefined" || document.visibilityState === "visible"
    );
  }
  return AppState.currentState === "active";
}
