// @vitest-environment happy-dom
/**
 * The provider's contract: resolve honestly, clamp the colours, persist quietly.
 *
 * The clamp is the part worth pinning. `resolved` must keep telling the truth
 * about the OS preference while `colors` stay on day, because that is what lets
 * the migration finish incrementally without the app going black-on-black — and
 * it is exactly the kind of two-part behaviour someone "simplifies" into one.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  __setColorScheme,
  __setWindowDimensions,
  Platform,
  Text,
} from "@admin/test-support/reactNativeStub";
import {
  createThemePreferenceStore,
  DARK_MODE_ENABLED,
  dayColors,
  nightColors,
  THEME_PREFERENCE_KEY,
  ThemeProvider,
  useTheme,
  useThemedStyles,
  type AdminTheme,
  type ThemePreferenceStore,
} from "@admin/theme";

/** A store that remembers nothing, for tests that only care about resolution. */
function emptyStore(): ThemePreferenceStore {
  return {
    read: () => Promise.resolve(null),
    readSync: () => null,
    write: () => Promise.resolve(),
  };
}

function Probe() {
  const { colors, resolved, preference, device, isLandscape, layout } =
    useTheme();
  return (
    <Text testID="probe">
      {[
        `resolved=${resolved}`,
        `preference=${preference}`,
        `canvas=${colors.canvas}`,
        `isDark=${String(colors.isDark)}`,
        `device=${device}`,
        `landscape=${String(isLandscape)}`,
        `columns=${layout.columns}`,
        `hero=${layout.heroScale}`,
      ].join(" ")}
    </Text>
  );
}

function renderProbe(store: ThemePreferenceStore = emptyStore()) {
  // Idempotent: the global cleanup only runs between tests, so a test that
  // re-renders after changing the viewport would otherwise leave two probes
  // mounted and `getByTestId` would match both.
  cleanup();
  render(
    <ThemeProvider store={store}>
      <Probe />
    </ThemeProvider>,
  );
  return screen.getByTestId("probe").textContent ?? "";
}

describe("ThemeProvider — resolution", () => {
  it("follows the OS when no preference is stored", () => {
    __setColorScheme("dark");
    const output = renderProbe();
    expect(output).toContain("resolved=dark");
    expect(output).toContain("preference=system");
  });

  it("resolves light when the OS reports no scheme at all", () => {
    __setColorScheme(null);
    expect(renderProbe()).toContain("resolved=light");
  });

  it("lets an explicit preference override the OS", () => {
    __setColorScheme("dark");
    Platform.OS = "web"; // readSync is web-only
    const store: ThemePreferenceStore = {
      ...emptyStore(),
      readSync: () => "light",
    };
    expect(renderProbe(store)).toContain("resolved=light");
  });
});

describe("ThemeProvider — dark mode", () => {
  it("renders the NIGHT palette when the OS asks for dark", () => {
    __setColorScheme("dark");
    const output = renderProbe();
    expect(output).toContain("resolved=dark");
    expect(output).toContain(`canvas=${nightColors.canvas}`);
    expect(output).toContain("isDark=true");
  });

  it("renders the DAY palette when the OS asks for light", () => {
    __setColorScheme("light");
    const output = renderProbe();
    expect(output).toContain("resolved=light");
    expect(output).toContain(`canvas=${dayColors.canvas}`);
    expect(output).toContain("isDark=false");
  });

  it("lets an explicit light preference beat a dark OS", () => {
    // The operator's choice outranks the system, which is the whole reason a
    // preference is stored at all.
    __setColorScheme("dark");
    Platform.OS = "web"; // readSync is web-only
    const store: ThemePreferenceStore = {
      ...emptyStore(),
      readSync: () => "light",
    };
    const output = renderProbe(store);
    expect(output).toContain("resolved=light");
    expect(output).toContain(`canvas=${dayColors.canvas}`);
  });

  it("has the kill switch ON, and the two palettes really differ", () => {
    // Turned on once the UNMIGRATED ratchet reached zero — every screen now
    // declares an explicit themed text colour, so the black-on-black failure
    // mode this flag existed to prevent is gone. Set it back to `false` in
    // darkModeFlag.ts to re-clamp; nothing else needs to change.
    expect(DARK_MODE_ENABLED).toBe(true);
    expect(nightColors.canvas).not.toBe(dayColors.canvas);
    expect(nightColors.ink).not.toBe(dayColors.ink);
  });
});

describe("ThemeProvider — viewport", () => {
  it("classifies a portrait phone as mobile, one column", () => {
    __setWindowDimensions({ width: 390, height: 844 });
    const output = renderProbe();
    expect(output).toContain("device=mobile");
    expect(output).toContain("columns=1");
    expect(output).toContain("hero=metricSmall");
  });

  it("keeps a LANDSCAPE phone on the mobile layout", () => {
    // 844 wide. A width-only breakpoint would call this a tablet and render two
    // columns on a 390pt-tall strip.
    __setWindowDimensions({ width: 844, height: 390 });
    const output = renderProbe();
    expect(output).toContain("device=mobile");
    expect(output).toContain("landscape=true");
    expect(output).toContain("columns=1");
  });

  it("gives a landscape tablet two columns and a desktop four", () => {
    __setWindowDimensions({ width: 1024, height: 768 });
    expect(renderProbe()).toContain("columns=2");
    __setWindowDimensions({ width: 1440, height: 1080 });
    expect(renderProbe()).toContain("columns=4");
  });
});

describe("useThemedStyles", () => {
  it("passes the whole theme, so layout needs no prop drilling", () => {
    __setWindowDimensions({ width: 1440, height: 1080 });
    const factory = (t: AdminTheme) => ({
      card: {
        backgroundColor: t.colors.card,
        width: `${100 / t.layout.columns}%`,
      },
    });

    function Styled() {
      const styles = useThemedStyles(factory);
      return <Text testID="styled">{String(styles.card.width)}</Text>;
    }

    render(
      <ThemeProvider store={emptyStore()}>
        <Styled />
      </ThemeProvider>,
    );
    expect(screen.getByTestId("styled").textContent).toBe("25%");
  });
});

describe("themePreferenceStore — the opposite policy to the session store", () => {
  it("HAS a web branch, where the session store deliberately throws", async () => {
    const backing = new Map<string, string>();
    const store = createThemePreferenceStore({
      platformOS: "web",
      loadSecureStore: () => Promise.reject(new Error("not on web")),
      getLocalStorage: () => ({
        getItem: (k: string) => backing.get(k) ?? null,
        setItem: (k: string, v: string) => void backing.set(k, v),
      }),
    });

    await store.write("dark");
    expect(backing.get(THEME_PREFERENCE_KEY)).toBe("dark");
    expect(store.readSync()).toBe("dark");
    await expect(store.read()).resolves.toBe("dark");
  });

  it("fails SILENTLY when storage is unavailable", async () => {
    const store = createThemePreferenceStore({
      platformOS: "ios",
      loadSecureStore: () => Promise.reject(new Error("keychain locked")),
    });
    // A theme that failed to load is cosmetic; the caller falls back to the OS.
    await expect(store.read()).resolves.toBeNull();
    await expect(store.write("dark")).resolves.toBeUndefined();
  });

  it("normalises a corrupt stored value instead of trusting it", async () => {
    const store = createThemePreferenceStore({
      platformOS: "web",
      loadSecureStore: () => Promise.reject(new Error("not on web")),
      getLocalStorage: () => ({
        getItem: () => "chartreuse",
        setItem: () => {},
      }),
    });
    await expect(store.read()).resolves.toBe("system");
  });

  it("returns null on native readSync — there is no synchronous native store", () => {
    const store = createThemePreferenceStore({
      platformOS: "ios",
      loadSecureStore: () =>
        Promise.resolve({
          getItemAsync: () => Promise.resolve("dark"),
          setItemAsync: () => Promise.resolve(),
        }),
    });
    expect(store.readSync()).toBeNull();
  });

  it("writes the named key to secure storage on native", async () => {
    const setItemAsync = vi.fn(() => Promise.resolve());
    const store = createThemePreferenceStore({
      platformOS: "ios",
      loadSecureStore: () =>
        Promise.resolve({
          getItemAsync: () => Promise.resolve(null),
          setItemAsync,
        }),
    });
    await store.write("light");
    expect(setItemAsync).toHaveBeenCalledWith(THEME_PREFERENCE_KEY, "light");
  });
});
