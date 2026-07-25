import { useEffect, useState } from "react";
import {
  type GranularConsent,
  initConsentStoreAsync,
  readGranularConsentSync,
  subscribeConsentChange,
  writeGranularConsent,
} from "./cookieConsentStorage";

export { initConsentStoreAsync };

export function useConsentStore(): {
  consent: GranularConsent;
  updateConsent: (updates: Partial<Omit<GranularConsent, "essential">>) => Promise<GranularConsent>;
} {
  const [consent, setConsent] = useState<GranularConsent>(() => readGranularConsentSync());

  useEffect(() => {
    initConsentStoreAsync().then((hydrated) => {
      setConsent(hydrated);
    });

    const unsubscribe = subscribeConsentChange((updated) => {
      setConsent(updated);
    });

    return unsubscribe;
  }, []);

  return {
    consent,
    updateConsent: writeGranularConsent,
  };
}
