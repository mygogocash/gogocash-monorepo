import { useEffect } from "react";
import { InteractionManager } from "react-native";
import { useRouter } from "expo-router";

import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useOnboardingGate } from "@mobile/onboarding/useOnboardingGate";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";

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
    const task = InteractionManager.runAfterInteractions(() => {
      router.replace("/onboarding" as never);
    });
    return () => task.cancel();
  }, [gate, router]);

  // The device flag is one async read; hold on a neutral state rather than
  // flashing Home under a first-time user or the intro at a returning one.
  if (gate !== "pass") {
    return (
      <CustomerRouteState testID="home-onboarding-gate" variant="loading" />
    );
  }

  return <CustomerHomeScreen />;
}
