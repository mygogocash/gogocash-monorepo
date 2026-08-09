import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Redirect, Stack, usePathname } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, View } from "react-native";

import {
  AdminSessionProvider,
  useSharedAdminSession,
} from "@admin/auth/AdminSessionProvider";
import { resolveRouteAccess } from "@admin/auth/routeAccess";

/**
 * Session gate for the whole app. Reads the SHARED session — a second
 * useAdminSession instance here would not see a sign-in that happened on the
 * sign-in screen.
 */
function SessionGate({ children }: { children: React.ReactNode }) {
  const { state } = useSharedAdminSession();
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
      <AdminSessionProvider>
        <SessionGate>
          <Stack screenOptions={{ headerShown: true }} />
        </SessionGate>
      </AdminSessionProvider>
    </QueryClientProvider>
  );
}
