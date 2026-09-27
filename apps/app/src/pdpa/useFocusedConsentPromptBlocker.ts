import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";

import { setConsentPromptBlocker } from "@mobile/pdpa/consentPromptBlockers";

/**
 * Route-level `useConsentPromptBlocker(true)`: holds the first-run consent
 * alert (and the push pre-prompt, which reads the same union) only while this
 * route is the focused screen. A copy left in the stack under another screen,
 * for example by a double push, releases the hold on blur and takes it back on
 * focus. Held from the first focused commit, the same moment the mount-scoped
 * hook would take it. Kept out of consentPromptBlockers.ts so that module
 * stays free of router imports.
 */
export function useFocusedConsentPromptBlocker(): void {
  const tokenRef = useRef<object | null>(null);
  if (tokenRef.current === null) tokenRef.current = {};
  useFocusEffect(
    useCallback(() => {
      const token = tokenRef.current as object;
      setConsentPromptBlocker(token, true);
      return () => setConsentPromptBlocker(token, false);
    }, []),
  );
}
