import { useCallback, useMemo, useRef } from "react";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  useLinkedMyCashbackAvailableTHB,
  useMyCashbackAccountLinked,
} from "@mobile/account/useProfileWalletAmount";
import {
  resolveActivityWalletState,
  type ActivityWalletState,
} from "@mobile/screens/v2/activity/activityModel";

export type ActivityWallet = {
  readonly state: ActivityWalletState;
  /** `null` while unknown — the MyCashback row waits for proof of a link. */
  readonly myCashbackLinked: boolean | null;
  /** Raw list-check payload, for the payout-correction selector. */
  readonly transactionsPayload: unknown;
  /** Stable across renders; refetches both wallet resources. */
  readonly retry: () => Promise<void>;
};

/**
 * The wallet's own resources, with no fixture money: `fixtureData: null` means a
 * fixtures or disabled build resolves to `unavailable`, never demo balances.
 * Shares the react-query cache (and account scoping) with the legacy wallet and
 * the Home cashback card, so a tab switch reuses what is already loaded.
 */
export function useActivityWallet(): ActivityWallet {
  const wallet = useCustomerAccountResource<null, unknown>({
    fixtureData: null,
    resourceId: "wallet",
  });
  const transactions = useCustomerAccountResource<null, unknown>({
    fixtureData: null,
    resourceId: "walletTransactions",
  });
  const myCashbackWithdrawableTHB = useLinkedMyCashbackAvailableTHB();
  const myCashbackLinked = useMyCashbackAccountLinked();

  const walletData = wallet.data;
  const walletSource = wallet.source;
  const walletStatus = wallet.status;
  const txData = transactions.data;
  const txSource = transactions.source;
  const txStatus = transactions.status;
  const state = useMemo(
    () =>
      resolveActivityWalletState({
        myCashbackWithdrawableTHB,
        transactions: { data: txData, source: txSource, status: txStatus },
        wallet: { data: walletData, source: walletSource, status: walletStatus },
      }),
    [
      myCashbackWithdrawableTHB,
      txData,
      txSource,
      txStatus,
      walletData,
      walletSource,
      walletStatus,
    ],
  );

  // The resource hook rebuilds `retry` every render; keep the latest pair in a
  // ref so callers (pull-to-refresh, tab re-press) get one stable function.
  const retriesRef = useRef([wallet.retry, transactions.retry] as const);
  retriesRef.current = [wallet.retry, transactions.retry] as const;
  const retry = useCallback(async () => {
    const [walletRetry, transactionsRetry] = retriesRef.current;
    await Promise.all([walletRetry(), transactionsRetry()]);
  }, []);

  return {
    myCashbackLinked,
    retry,
    state,
    transactionsPayload: txData,
  };
}
