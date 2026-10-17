import { NavigationContext } from "expo-router/react-navigation";
import { useContext, useEffect, useState } from "react";

/**
 * Whether the screen hosting this component is the focused route. Unlike
 * `useIsFocused`, it is safe outside a navigator (returns true), so render
 * tests and non-navigator hosts do not throw. Used to scope screen-wide side
 * effects such as `<StatusBar style="light" />`, which expo-status-bar keeps
 * on a stack: an entry left mounted under a pushed screen would win there,
 * and for pausing loops (shimmer, typing hints, Home widgets) while another
 * screen is in front.
 */
export function useScreenFocused(): boolean {
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  useEffect(() => {
    if (!navigation) return;
    // Re-sync: focus may have changed between the first render and this effect.
    setFocused(navigation.isFocused());
    const offFocus = navigation.addListener("focus", () => setFocused(true));
    const offBlur = navigation.addListener("blur", () => setFocused(false));
    return () => {
      offFocus();
      offBlur();
    };
  }, [navigation]);
  return focused;
}
