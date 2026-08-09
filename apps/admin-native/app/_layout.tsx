import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Redirect, Stack, usePathname } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, View } from "react-native";

import { resolveRouteAccess } from "@admin/auth/routeAccess";
import { useAdminSession } from "@admin/auth/useAdminSession";

/**
 * Session gate for the whole app.
 *
 * Until this existed every route rendered signed out. The api client failed
 * closed so nothing leaked, but a fee editor still drew itself and its
 * confirmation would have read "from unset to 25" because the load had failed —
 * and "unset" is a plausible current value.
 */
function SessionGate({ children }: { children: React.ReactNode }) {
  const { state } = useAdminSession();
  const pathname = usePathname();
  const access = resolveRouteAccess(state.status, pathname);

  if (access.allow) return <>{children}</>;
  if (access.redirectTo === null) {
    // Reading the store. Redirecting here would bounce an operator with a valid
    // session to sign-in on every cold start.
    return (
      <View style={{ alignItems: "center", flex: 1, justifyContent: "center" }}>
        <ActivityIndicator accessibilityLabel="Restoring session" />
      </View>
    );
  }
  return <Redirect href={access.redirectTo} />;
}

export default function RootLayout() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <SessionGate>
        <Stack screenOptions={{ headerShown: true }} />
      </SessionGate>
    </QueryClientProvider>
  );
}
