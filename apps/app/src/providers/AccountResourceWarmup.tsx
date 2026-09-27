import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import {
  prefetchAuthedAccountResources,
  prefetchPublicHomeResources,
} from "@mobile/account/accountResourcePrefetch";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";

/**
 * Starts public and authed account-resource queries as soon as the query client
 * is mounted — before route screens render — so home banners and wallet/profile
 * data are warm on first paint. Waits for session hydration so a VN member is
 * not prefetched as Thailand.
 */
export function AccountResourceWarmup() {
  const queryClient = useQueryClient();
  const session = useMobileSessionSnapshot();
  const sessionHydrated = useMobileSessionHydrated();
  const catalogCountry = useCatalogCountry();
  const env = getMobileEnv();
  const shellVariant = useCustomerShellVariant();

  useEffect(() => {
    if (!env.apiUrl || !sessionHydrated) {
      return;
    }

    void prefetchPublicHomeResources(
      queryClient,
      env.apiUrl,
      env.accountDataSource,
      catalogCountry,
      { includeDeals: shellVariant === "v2" },
    );
  }, [catalogCountry, env.accountDataSource, env.apiUrl, queryClient, sessionHydrated, shellVariant]);

  useEffect(() => {
    if (
      !env.apiUrl ||
      !sessionHydrated ||
      !hasUsableMobileSessionToken(session, env.accountDataSource)
    ) {
      return;
    }

    void prefetchAuthedAccountResources(
      queryClient,
      env.apiUrl,
      env.accountDataSource,
      session,
      catalogCountry,
    );
  }, [
    catalogCountry,
    env.accountDataSource,
    env.apiUrl,
    queryClient,
    session,
    sessionHydrated,
  ]);

  return null;
}
