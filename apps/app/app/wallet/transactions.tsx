import { Redirect, useLocalSearchParams } from "expo-router";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { isDesignMixOn } from "@mobile/design/designMix";
import { useCopy } from "@mobile/i18n/useCopy";
import { WalletGuideAllTransactions, useWalletGuideRows } from "@mobile/screens/guide/wallet/WalletGuide";
import type { WalletGuideFilter, WalletGuideTab } from "@mobile/screens/guide/wallet/walletGuideModel";

/**
 * Wallet "View more" (design guide, owner approved 2026-10-08): every row of
 * the month. Only the local design mix has this page; anywhere else the path
 * goes to the Wallet. (gogocash-v2 sends it to the 2.0 Activity hub's
 * Messages tab, which this app does not have.)
 */
export default function WalletTransactionsRoute() {
  const tc = useCopy();
  const { isAuthed, ready } = useAuthGuardSession();
  const params = useLocalSearchParams<{ month?: string; q?: string; tab?: string; year?: string }>();
  if (!isDesignMixOn("guideWallet")) return <Redirect href="/wallet" />;
  if (!ready) return <CustomerRouteState variant="loading" />;
  if (!isAuthed) return <Redirect href={(buildProtectedLoginRedirect("/wallet/transactions") ?? "/login") as never} />;
  const month = Number(params.month);
  const year = Number(params.year);
  const tab: WalletGuideTab = params.tab === "earn" || params.tab === "withdraw" ? params.tab : "all";
  return (
    <AllTransactionsPage
      initial={{
        month: Number.isInteger(month) && month >= 0 && month < 12 ? month : undefined,
        query: typeof params.q === "string" ? params.q : "",
        tab,
        year: Number.isInteger(year) && year > 2000 ? year : undefined,
      }}
      title={tc("All transactions")}
    />
  );
}

/**
 * The shell owns the page scroller, so it owns pull to refresh: a pull re-reads
 * the member's transactions (the list the page below draws, shared through the
 * query cache, so both settle on the same answer).
 */
function AllTransactionsPage({ initial, title }: { initial: Partial<WalletGuideFilter>; title: string }) {
  const { resource } = useWalletGuideRows();
  return (
    <AccountPageShell activeRouteId="wallet" contentEdgeToEdge onRefresh={resource.retry} showTitle={false} title={title}>
      <WalletGuideAllTransactions initial={initial} />
    </AccountPageShell>
  );
}
