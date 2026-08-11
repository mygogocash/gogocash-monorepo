/**
 * The one place the theme and the viewport are resolved.
 *
 * ONE SUBSCRIPTION, NOT ONE PER COMPONENT. 36 screens each calling
 * `useWindowDimensions()` means N re-renders per frame while the OS interpolates
 * a rotation. Subscribing once here and passing the result through context
 * re-renders the tree once, and gives `useThemedStyles` a single stable memo key.
 * It also makes the value reachable from `ThemedStack`'s `screenOptions`, which
 * sits outside every screen.
 *
 * DARK MODE IS CLAMPED, NOT DISABLED. `resolved` is computed honestly and is
 * observable in tests; only the COLOURS are held to day until
 * `DARK_MODE_ENABLED` flips. Not one of the 36 pre-migration screens sets a text
 * colour, and RN's default `Text` is black — so a dark canvas today would render
 * black-on-black and look like the design broke rather than like the migration is
 * unfinished.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Platform, useColorScheme, useWindowDimensions } from "react-native";

import {
  classifyDevice,
  layoutFor,
  type DeviceClass,
  type Layout,
} from "./breakpoints";
import { DARK_MODE_ENABLED } from "./darkModeFlag";
import { getColorsForTheme, type AdminColors } from "./palette";
import {
  DEFAULT_THEME_PREFERENCE,
  resolveAdminTheme,
  type ResolvedTheme,
  type ThemePreference,
} from "./resolveTheme";
import {
  createThemePreferenceStore,
  type ThemePreferenceStore,
} from "./themePreferenceStore";

export type AdminTheme = {
  readonly colors: AdminColors;
  readonly isDark: boolean;
  readonly device: DeviceClass;
  readonly isLandscape: boolean;
  readonly layout: Layout;
};

type ThemeContextValue = AdminTheme & {
  readonly preference: ThemePreference;
  /** What the OS + preference actually resolve to, before the dark clamp. */
  readonly resolved: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function defaultStore(): ThemePreferenceStore {
  return createThemePreferenceStore({
    platformOS: Platform.OS,
    loadSecureStore: () => import("expo-secure-store"),
  });
}

export function ThemeProvider({
  children,
  store,
}: {
  children: ReactNode;
  /** Injected in tests. */
  store?: ThemePreferenceStore;
}) {
  const preferenceStore = useMemo(() => store ?? defaultStore(), [store]);

  // Web reads synchronously so the first paint is already correct; native has no
  // synchronous store and starts from the OS scheme, which is the right default.
  const [preference, setPreferenceState] = useState<ThemePreference>(
    () => preferenceStore.readSync() ?? DEFAULT_THEME_PREFERENCE,
  );

  useEffect(() => {
    let cancelled = false;
    void preferenceStore.read().then((stored) => {
      if (!cancelled && stored !== null) setPreferenceState(stored);
    });
    return () => {
      cancelled = true;
    };
  }, [preferenceStore]);

  const setPreference = useCallback(
    (next: ThemePreference) => {
      setPreferenceState(next);
      void preferenceStore.write(next);
    },
    [preferenceStore],
  );

  const systemScheme = useColorScheme();
  const { width, height } = useWindowDimensions();

  const resolved = resolveAdminTheme(preference, systemScheme);
  const device = classifyDevice(width, height);
  const isLandscape = width > height;

  const value = useMemo<ThemeContextValue>(() => {
    const effective: ResolvedTheme = DARK_MODE_ENABLED ? resolved : "light";
    const colors = getColorsForTheme(effective);
    return {
      colors,
      isDark: colors.isDark,
      device,
      isLandscape,
      layout: layoutFor(device, isLandscape),
      preference,
      resolved,
      setPreference,
    };
  }, [resolved, device, isLandscape, preference, setPreference]);

  return (
    <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
  );
}

export class ThemeProviderMissingError extends Error {
  constructor() {
    super(
      "useTheme() was called outside <ThemeProvider>. The provider belongs in " +
        "app/_layout.tsx, above AdminSessionProvider — the session-restore " +
        "spinner and WebFallbackScreen both render before a session exists and " +
        "still need colours.",
    );
    this.name = "ThemeProviderMissingError";
  }
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (value === null) throw new ThemeProviderMissingError();
  return value;
}
