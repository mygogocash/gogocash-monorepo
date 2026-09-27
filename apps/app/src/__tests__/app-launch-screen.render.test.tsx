import { act, screen } from "@testing-library/react";
import { createElement } from "react";
import { Appearance, Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppLaunchScreen } from "@mobile/components/AppLaunchScreen";
import { LocaleProvider, useRegion } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import * as localeStorage from "@mobile/i18n/localeStorage";
import * as regionStorage from "@mobile/i18n/regionStorage";
import * as themeStorage from "@mobile/theme/themePreferenceStorage";

// Bypass the harness's already-hydrated LocaleProvider to exercise first native paint.
const { render } = await vi.importActual<
  typeof import("@testing-library/react")
>("@testing-library/react");
const originalPlatform = Platform.OS;
afterEach(() => {
  Platform.OS = originalPlatform;
  vi.restoreAllMocks();
});

function RegionProbe() {
  const { region } = useRegion();
  return createElement("span", null, `Ready: ${region}`);
}

describe("branded app launch", () => {
  it("shows the existing brand and bottom attribution before locale/region hydration, then releases content immediately", async () => {
    Platform.OS = "android";
    let resolveLocale!: (value: string) => void;
    let resolveRegion!: (value: string) => void;
    vi.spyOn(localeStorage, "readStoredLocale").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveLocale = resolve;
        }),
    );
    vi.spyOn(regionStorage, "readStoredRegion").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRegion = resolve;
        }),
    );
    render(
      <ThemeProvider>
        <LocaleProvider fallback={<AppLaunchScreen />}>
          <RegionProbe />
        </LocaleProvider>
      </ThemeProvider>,
    );
    expect(
      screen
        .getByRole("progressbar", { name: "GoGoCash" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    expect(screen.getByText("By GoGo")).toBeTruthy();
    expect(screen.queryByText(/Ready:/)).toBeNull();
    await act(async () => {
      resolveLocale("th");
    });
    expect(screen.getByText("By GoGo")).toBeTruthy();
    expect(screen.queryByText(/Ready:/)).toBeNull();
    await act(async () => {
      resolveRegion("TH");
    });
    expect(screen.getByText("Ready: TH")).toBeTruthy();
    expect(screen.queryByText("By GoGo")).toBeNull();
  });
});

/** react-native-web serialises opaque colours as `rgba(r, g, b, 1.00)`. */
function hexToRgba(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, 1.00)`;
}

const LIGHT_GROUND = hexToRgba(lightColors.white);
const DARK_GROUND = hexToRgba(darkColors.background);

function launchGround(): string {
  return getComputedStyle(
    screen.getByRole("progressbar", { name: "GoGoCash" }),
  ).backgroundColor;
}

/** Launch screen under the real ThemeProvider, as the root layout mounts it. */
function renderLaunch() {
  render(
    <ThemeProvider>
      <AppLaunchScreen />
    </ThemeProvider>,
  );
}

describe("launch ground (day-mode default)", () => {
  it("native > given a dark OS and nothing stored > then paints the light launch like the native splash", async () => {
    Platform.OS = "android";
    vi.spyOn(Appearance, "getColorScheme").mockReturnValue("dark");
    vi.spyOn(themeStorage, "readStoredThemePreference").mockResolvedValue(null);
    renderLaunch();
    await act(async () => {});

    expect(launchGround()).toBe(LIGHT_GROUND);
  });

  it("native > given a stored dark choice that hydrates mid-launch > then stays light instead of flipping", async () => {
    Platform.OS = "ios";
    vi.spyOn(Appearance, "getColorScheme").mockReturnValue("dark");
    vi.spyOn(themeStorage, "readStoredThemePreference").mockResolvedValue(
      "dark",
    );
    renderLaunch();
    expect(launchGround()).toBe(LIGHT_GROUND);
    await act(async () => {});

    expect(launchGround()).toBe(LIGHT_GROUND);
  });

  it("web > given a dark OS and nothing stored > then paints the light launch", () => {
    Platform.OS = "web";
    vi.spyOn(Appearance, "getColorScheme").mockReturnValue("dark");
    vi.spyOn(themeStorage, "readStoredThemePreferenceSync").mockReturnValue(
      null,
    );
    renderLaunch();

    expect(launchGround()).toBe(LIGHT_GROUND);
  });

  it("web > given a synchronously stored dark choice > then paints the dark launch from the first frame", () => {
    Platform.OS = "web";
    vi.spyOn(themeStorage, "readStoredThemePreferenceSync").mockReturnValue(
      "dark",
    );
    renderLaunch();

    expect(launchGround()).toBe(DARK_GROUND);
  });
});
