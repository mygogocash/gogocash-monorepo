import { createContext } from "react";

/*
 * Test double for `expo-router/react-navigation`: render tests alias the
 * `expo-router` package to expoRouterStub.tsx, which would swallow this subpath.
 * Components that read the navigation context directly (e.g. ShimmerBlock's
 * focus-aware loop) get "no navigator" here and behave as focused.
 */
export const NavigationContext = createContext<undefined>(undefined);
