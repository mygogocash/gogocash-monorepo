import { useEffect } from "react";
import { useRouter } from "expo-router";

import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { deferRootNavigation } from "@mobile/navigation/deferRootNavigation";
import { useOnboardingGate } from "@mobile/onboarding/useOnboardingGate";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";
import { RouteHead } from "@mobile/web/RouteHead";
import { pageMetadata } from "@mobile/web/staticMetadata";

export const generateMetadata = () => pageMetadata("/");

export default function HomeRoute() {
  const router = useRouter();
  const gate = useOnboardingGate();

  // Home lives inside `(tabs)`. `<Redirect>` cannot reach the root-stack
  // `/onboarding` screen from a tab scene on native (blank tab) — same reason
  // `/profile` redirects to `/login` imperatively. `router.replace` targets the
  // root navigator.
  useEffect(() => {
    if (gate !== "show") {
      return;
    }
    return deferRootNavigation(() => router.replace("/onboarding" as never));
  }, [gate, router]);

  // The device flag is one async read; hold on a neutral state rather than
  // flashing Home under a first-time user or the intro at a returning one.
  if (gate !== "pass") {
    return (
      <CustomerRouteState testID="home-onboarding-gate" variant="loading" />
    );
  }

  return (
    <>
      <RouteHead
        webPath="/"
        title="GoGoCash — Earn Cashback on Every Spend"
        description="Cashback on shopping at Shopee, Lazada, Agoda and more. Save and earn rewards in Thailand and SEA."
      />
      <CustomerHomeScreen />
    </>
  );
}
