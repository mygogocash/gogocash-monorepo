import { useRouter } from "expo-router";
import { useEffect } from "react";
import { Platform } from "react-native";

import { getMobileEnv } from "@mobile/config/env";
import { isWebMcpEnabled } from "@mobile/config/featureFlags";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

import { createOfferCatalogSearchPort } from "./catalogPort";
import { attachWebMcp } from "./register";
import { getWebMcpSession, useWebMcpSnapshot } from "./session";

export function WebMcpRoot() {
  const enabled = isWebMcpEnabled();
  const catalogCountry = useCatalogCountry();
  const router = useRouter();
  const snapshot = useWebMcpSnapshot();
  const env = getMobileEnv();

  useEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    getWebMcpSession().setSearchPort(
      createOfferCatalogSearchPort({
        apiUrl: env.apiUrl,
        regionCode: catalogCountry,
      }),
    );
  }, [catalogCountry, enabled, env.apiUrl]);

  useEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    const session = getWebMcpSession();
    let disposed = false;
    let handle: { dispose: () => void } | null = null;
    void attachWebMcp(session).then((next) => {
      if (disposed) {
        next?.dispose();
        return;
      }
      handle = next;
    });
    return () => {
      disposed = true;
      handle?.dispose();
    };
  }, [enabled]);

  useEffect(() => {
    if (Platform.OS !== "web" || !enabled) return;
    const href = snapshot.navigationHref;
    if (!href) return;
    router.push(href as never);
    getWebMcpSession().clearNavigation();
  }, [enabled, router, snapshot.navigationHref]);

  return null;
}
