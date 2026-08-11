/**
 * `render`, wrapped in a ThemeProvider.
 *
 * Every themed component calls `useThemedStyles`, which throws without a
 * provider — deliberately, so a missing provider surfaces as a loud error rather
 * than as silently unstyled UI. That means each migrated component's test needs a
 * wrapper, and 36 files migrating one at a time is exactly the wrong place to
 * copy-paste one.
 *
 * The store is a no-op: a component test cares about the styles it computes, not
 * about persistence. Tests that DO care drive `createThemePreferenceStore`
 * directly (see `theme-provider.test.tsx`).
 *
 * To test a component at a different breakpoint or theme, call
 * `__setWindowDimensions` / `__setColorScheme` from the react-native stub before
 * rendering; the global `afterEach` resets both.
 */

import { render, type RenderOptions } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

import { ThemeProvider, type ThemePreferenceStore } from "@admin/theme";

const noopStore: ThemePreferenceStore = {
  read: () => Promise.resolve(null),
  readSync: () => null,
  write: () => Promise.resolve(),
};

function ThemeHarness({ children }: { children: ReactNode }) {
  return <ThemeProvider store={noopStore}>{children}</ThemeProvider>;
}

export function renderWithTheme(
  ui: ReactElement,
  options?: Omit<RenderOptions, "wrapper">,
) {
  return render(ui, { wrapper: ThemeHarness, ...options });
}
