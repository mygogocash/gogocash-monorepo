import { useEffect, useRef } from "react";

import { useCopy } from "@mobile/i18n/useCopy";
import {
  defaultNativeConsentAlertDeps,
  startNativeConsentAlert,
} from "@mobile/pdpa/nativeConsentAlert";

/**
 * Asks phone users for the in-app analytics consent with the system alert, once
 * per app run (#5116 follow-up). Renders nothing.
 *
 * Mounted in AppProviders inside routedContent, which renders only once fonts and
 * the session bootstrap are ready, so the first screen is already up. On iOS the
 * alert waits for the ATT launch prompt to settle first.
 */
export function NativeConsentAlertPrompt(): null {
  const tc = useCopy();
  // The effect below starts once per mount. A locale change must not restart it,
  // so the translator is read through a ref at the moment the alert is shown.
  const translateRef = useRef(tc);
  useEffect(() => {
    translateRef.current = tc;
  }, [tc]);

  useEffect(
    () =>
      startNativeConsentAlert(
        defaultNativeConsentAlertDeps((english) => translateRef.current(english)),
      ),
    [],
  );

  return null;
}
