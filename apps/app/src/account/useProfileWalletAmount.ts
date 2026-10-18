import { useMemo } from "react";

import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  PROFILE_WALLET_AMOUNT_PLACEHOLDER,
  resolveLinkedMyCashbackAvailableTHB,
  resolveMyCashbackAccountLinked,
  resolveProfileWalletAmount,
} from "@mobile/account/resolveProfileWalletAmount";
import { isCheckWithdrawResponse } from "@mobile/api/walletTypes";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";

const WALLET_FIXTURE_DATA = {
  netAmount: 0,
  netAmountTHB: 0,
  totalPayoutTHB: 0,
  totalPayoutUSD: 0,
};

const WALLET_MY_CASHBACK_FIXTURE_DATA = {
  totalMyCashbackTHB: 0,
  totalMyCashbackUSD: 0,
  availableUSD: 0,
  availableTHB: 0,
};

export function useProfileWalletAmount(): {
  amount: string;
  isLoading: boolean;
  /**
   * The GoGoCash total as a NUMBER, or null when the backend payload was not a
   * valid check-withdraw response (in which case `amount` fell back to
   * `session.wallet` or the placeholder). Exposed so the profile card can add a
   * linked MyCashback balance to it — a formatted string cannot be summed.
   */
  netAmountTHB: number | null;
  /** Re-read the wallet behind `amount` (pull to refresh); settles when it is in. */
  refresh: () => Promise<void> | void;
} {
  const env = useMemo(() => getMobileEnv(), []);
  const session = useMobileSessionSnapshot();
  const useBackend = env.accountDataSource === "backend";
  const walletResource = useCustomerAccountResource({
    enabled: useBackend,
    fixtureData: WALLET_FIXTURE_DATA,
    resourceId: "wallet",
  });

  const walletLoading =
    useBackend &&
    (walletResource.status === "loading" || walletResource.status === "offline");

  const sessionWallet = typeof session?.wallet === "string" ? session.wallet : undefined;

  const amount = resolveProfileWalletAmount(env.accountDataSource, sessionWallet, walletResource.data);

  return {
    amount,
    isLoading: walletLoading && amount === PROFILE_WALLET_AMOUNT_PLACEHOLDER,
    netAmountTHB:
      useBackend && isCheckWithdrawResponse(walletResource.data)
        ? walletResource.data.netAmountTHB
        : null,
    refresh: walletResource.retry,
  };
}

/**
 * Withdrawable linked-MyCashback THB for the signed-in member, or null when
 * there is none to show (no link, zero/negative remaining, malformed payload, or
 * fixtures mode). See `resolveLinkedMyCashbackAvailableTHB` for why zero and
 * negative are both treated as "nothing to show".
 *
 * Separate from the wallet resource because it is a separate endpoint —
 * `checkWithdraw` (POST /withdraw/check) contains no MyCashback money at all.
 */
/**
 * #1419 — whether the member holds a linked MyCashback account, so the wallet can
 * hide that row for members who never signed up rather than showing them 0.00 for
 * a product they do not have. Reads the same resource as the balance hook below;
 * see `resolveMyCashbackAccountLinked` for why the amount cannot answer this.
 */
export function useMyCashbackAccountLinked(): boolean | null {
  const env = useMemo(() => getMobileEnv(), []);
  const useBackend = env.accountDataSource === "backend";
  const myCashbackResource = useCustomerAccountResource({
    enabled: useBackend,
    fixtureData: WALLET_MY_CASHBACK_FIXTURE_DATA,
    resourceId: "walletMyCashback",
  });

  return resolveMyCashbackAccountLinked(
    env.accountDataSource,
    myCashbackResource.data,
  );
}

export function useLinkedMyCashbackAvailableTHB(): number | null {
  const env = useMemo(() => getMobileEnv(), []);
  const useBackend = env.accountDataSource === "backend";
  const myCashbackResource = useCustomerAccountResource({
    enabled: useBackend,
    fixtureData: WALLET_MY_CASHBACK_FIXTURE_DATA,
    resourceId: "walletMyCashback",
  });

  return resolveLinkedMyCashbackAvailableTHB(
    env.accountDataSource,
    myCashbackResource.data,
  );
}
