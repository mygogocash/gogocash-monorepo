import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { invalidateCustomerWalletQueries } from "@mobile/account/invalidateCustomerWalletQueries";
import { ApiError } from "@mobile/api/client";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { resolveMobileSessionIdentity } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { getSolanaWalletMode } from "@mobile/config/featureFlags";
import { mobileWalletPlatformClient } from "@mobile/solana/mobileWallet";
import type { MobileWalletPlatformClient } from "@mobile/solana/mobileWallet.types";

import {
  createSolanaWithdrawApi,
  type SolanaWithdrawBaseClient,
  type SolanaWithdrawConfig,
} from "./solanaWithdrawApi";
import { isMobileWalletNativeModulePresent } from "./mwaNativeModule";
import { resolveSolanaWithdrawOffer } from "./solanaWithdrawOffer";
import type { SolanaWithdrawRefreshTarget } from "./useSolanaWithdraw";

export function solanaWithdrawConfigQueryKey(accountId: string | null) {
  return ["withdraw", "solana", "config", accountId] as const;
}

/**
 * The shared API client, acquired per call. A missing client is reported as
 * a transport failure so a submit treats it as uncertain and retries the
 * same key rather than starting over.
 */
export function lazySharedSolanaClient(): SolanaWithdrawBaseClient {
  const acquire = async () => {
    const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
    if (!client) {
      throw new ApiError("No API client is available.", 0, "NETWORK_ERROR");
    }
    return client;
  };
  return {
    async get<T>(...args: Parameters<SolanaWithdrawBaseClient["get"]>) {
      return (await acquire()).get<T>(...args);
    },
    async post<T>(...args: Parameters<SolanaWithdrawBaseClient["post"]>) {
      return (await acquire()).post<T>(...args);
    },
  };
}

export type SolanaWithdrawOption = {
  /** New withdrawals may start: every gate agrees (#2997). */
  offered: boolean;
  /**
   * The method is listed and its panel may stay mounted: offered, or GET
   * config reports an active withdrawal (returned even while the rail is
   * paused, §7.1, so the app can resume polling), or the panel is mid-flow.
   */
  listed: boolean;
  config: SolanaWithdrawConfig | null;
  /** Spread onto SolanaWalletWithdrawPanel. */
  panelProps: {
    acceptingNew: boolean;
    onActiveChange: (active: boolean) => void;
    onRefresh: (target: SolanaWithdrawRefreshTarget) => void;
  };
};

/**
 * "Solana wallet (USDC)" is offered only when the build ceiling, the MWA
 * module and GET /withdraw/solana/config all agree (#2997). While the
 * ceiling is hidden or MWA is absent, no config request is ever made.
 */
export function useSolanaWithdrawOption({
  enabled,
  wallet = mobileWalletPlatformClient,
}: {
  enabled: boolean;
  wallet?: MobileWalletPlatformClient;
}): SolanaWithdrawOption {
  const mode = getSolanaWalletMode();
  // "The MWA module is present": the Android client, its build gate, and the
  // native module in this binary (an OTA can land on a build without it).
  const walletAvailable =
    wallet.supportsMobileWallet &&
    wallet.isAvailable() &&
    isMobileWalletNativeModulePresent();
  const session = useMobileSessionSnapshot();
  const identity = useMemo(
    () => resolveMobileSessionIdentity(session),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session?._id, session?.access_token],
  );
  const gate =
    enabled && mode === "enabled" && walletAvailable && identity !== null;
  const query = useQuery({
    queryKey: solanaWithdrawConfigQueryKey(identity?.accountId ?? null),
    enabled: gate,
    retry: false,
    staleTime: 30_000,
    queryFn: () =>
      createSolanaWithdrawApi(
        lazySharedSolanaClient(),
        identity ?? undefined,
      ).getConfig(),
  });
  const config = gate ? (query.data ?? null) : null;
  const offered =
    gate &&
    resolveSolanaWithdrawOffer({
      mode,
      walletAvailable,
      buildCluster: process.env.EXPO_PUBLIC_SOLANA_CLUSTER,
      config,
    });
  // Only a read-only follow-up of a claim the server already holds: no
  // wallet prompt and no challenge can start unless `offered`.
  const resumable = gate && config?.active_withdrawal_id != null;
  const [panelActive, setPanelActive] = useState(false);

  const queryClient = useQueryClient();
  const accountId = identity?.accountId ?? null;
  const onRefresh = useCallback(
    (target: SolanaWithdrawRefreshTarget) => {
      if (target === "balance") {
        void invalidateCustomerWalletQueries(queryClient);
      }
      void queryClient.invalidateQueries({
        queryKey: solanaWithdrawConfigQueryKey(accountId),
      });
    },
    [accountId, queryClient],
  );

  return {
    offered,
    listed: gate && config !== null && (offered || resumable || panelActive),
    config,
    panelProps: {
      acceptingNew: offered,
      onActiveChange: setPanelActive,
      onRefresh,
    },
  };
}
