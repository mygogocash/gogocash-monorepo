"use client";

import "@/lib/installFirebaseStaticShims";
import "@/lib/diagnostics/installProblemLog";
import { SidebarProvider } from "@/context/SidebarContext";
import { ThemeProvider } from "@/context/ThemeContext";
import ThemeColorMeta from "@/components/theme/ThemeColorMeta";
import DateInputCalendarAutoOpen from "@/components/datepicker/DateInputCalendarAutoOpen";
import type { Session } from "next-auth";
import { SessionProvider } from "next-auth/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { getQueryClient } from "@/lib/query/queryClient";
import { Toaster } from "react-hot-toast";

export default function ClientProviders({
  children,
  session,
}: {
  children: React.ReactNode;
  session?: Session | null;
}) {
  // Inside the component, NOT at module scope: at module scope this resolves
  // once per server PROCESS and is shared across operators. Deliberately not
  // `useState` either — with no suspense boundary between here and the code
  // that may suspend, React would discard the client on a suspended first
  // render. `getQueryClient` already owns the singleton decision.
  const queryClient = getQueryClient();

  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider
        session={session}
        refetchOnWindowFocus={false}
        refetchInterval={0}
      >
        <ThemeProvider>
          <ThemeColorMeta />
          <DateInputCalendarAutoOpen />
          <Toaster
            position="top-right"
            containerStyle={{
              top: "max(1rem, env(safe-area-inset-top, 0px))",
              right: "max(1rem, env(safe-area-inset-right, 0px))",
            }}
            toastOptions={{
              className:
                "!bg-white !text-gray-900 !border !border-gray-200 dark:!bg-gray-800 dark:!text-gray-100 dark:!border-gray-700",
            }}
          />
          <SidebarProvider>{children}</SidebarProvider>
        </ThemeProvider>
      </SessionProvider>
    </QueryClientProvider>
  );
}
