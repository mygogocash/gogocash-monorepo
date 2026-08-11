import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Redirect, usePathname, useSegments } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, View } from "react-native";

import {
  AdminSessionProvider,
  useSharedAdminSession,
} from "@admin/auth/AdminSessionProvider";
import { resolveRouteAccess } from "@admin/auth/routeAccess";
import { resolveMigrationGate } from "@admin/migration/migrationGate";
import { WebFallbackScreen } from "@admin/screens/WebFallbackScreen";
import { ThemeProvider } from "@admin/theme";
// Direct import, not via the barrel: this module pulls in expo-router, which the
// node test environment cannot parse. See the note in src/theme/index.ts.
import { ThemedStack } from "@admin/theme/ThemedStack";

/**
 * Session gate for the whole app. Reads the SHARED session — a second
 * useAdminSession instance here would not see a sign-in that happened on the
 * sign-in screen.
 */
function SessionGate({ children }: { children: React.ReactNode }) {
  const { state } = useSharedAdminSession();
  const pathname = usePathname();
  const access = resolveRouteAccess(state.status, pathname);

  if (access.allow) {
    return <>{children}</>;
  }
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

/**
 * Migration gate for the whole app — the production caller of
 * resolveScreenTarget(). Lives in the layout, not in route files, so every
 * route (including future ones) passes it by construction; a per-screen hook
 * would fail open the day someone forgets it.
 *
 * Sits INSIDE SessionGate: the web-fallback screen must never render to a
 * signed-out operator, and the session gate already owns /sign-in routing.
 */
function MigrationGate({ children }: { children: React.ReactNode }) {
  const segments = useSegments();
  const pathname = usePathname();
  const verdict = resolveMigrationGate(segments);

  if (verdict.kind === "native") return <>{children}</>;
  return (
    <WebFallbackScreen
      pathname={pathname}
      pattern={verdict.pattern}
      reason={verdict.reason}
    />
  );
}

export default function RootLayout() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      {/*
        ThemeProvider sits ABOVE AdminSessionProvider on purpose: two surfaces
        render before a session exists and both need colours — the
        session-restore spinner in SessionGate, and WebFallbackScreen.
      */}
      <ThemeProvider>
        <AdminSessionProvider>
          <SessionGate>
            <MigrationGate>
              {/*
                ThemedStack, not a bare Stack: `userInterfaceStyle: "automatic"`
                hands the native header to the OS, so a dark-mode phone would
                otherwise show a dark bar above a day-clamped body.
              */}
              <ThemedStack />
            </MigrationGate>
          </SessionGate>
        </AdminSessionProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}
