import { fireEvent, render, screen, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

type ThemePreference = "light" | "dark" | "system";

const rn = vi.hoisted(() => ({
  Platform: { OS: "ios" as "ios" | "android" | "web" },
  scheme: "light" as "light" | "dark",
}));

vi.mock("react-native", () => ({
  Platform: rn.Platform,
  useColorScheme: () => rn.scheme,
}));

vi.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

afterEach(() => {
  rn.Platform.OS = "ios";
  rn.scheme = "light";
  vi.restoreAllMocks();
});

/**
 * Mount a fresh ThemeProvider whose storage returns `stored`. Native hydration
 * is left pending until the returned `hydrate()` is called.
 */
async function mountThemeProvider(stored: ThemePreference | null) {
  vi.resetModules();

  let resolveHydration: ((value: ThemePreference | null) => void) | null = null;
  const storage = await import("@mobile/theme/themePreferenceStorage");
  vi.spyOn(storage, "readStoredThemePreferenceSync").mockReturnValue(
    rn.Platform.OS === "web" ? stored : null,
  );
  vi.spyOn(storage, "readStoredThemePreference").mockImplementation(
    () =>
      new Promise<ThemePreference | null>((resolve) => {
        resolveHydration = resolve;
      }),
  );
  const writeStoredThemePreference = vi
    .spyOn(storage, "writeStoredThemePreference")
    .mockResolvedValue(undefined);

  const { ThemeProvider, useTheme } = await import("@mobile/theme/ThemeProvider");

  function ThemeProbe() {
    const { preference, resolved, setPreference } = useTheme();

    return (
      <button data-testid="theme-probe" onClick={() => setPreference("dark")}>
        {preference}:{resolved}
      </button>
    );
  }

  render(
    <ThemeProvider>
      <ThemeProbe />
    </ThemeProvider>,
  );

  return {
    probe: () => screen.getByTestId("theme-probe"),
    writeStoredThemePreference,
    hydrate: async (value: ThemePreference | null = stored) => {
      await act(async () => {
        resolveHydration?.(value);
        await Promise.resolve();
      });
    },
  };
}

describe("ThemeProvider", () => {
  it("does not let late native storage hydration overwrite a newer user preference", async () => {
    const { probe, hydrate, writeStoredThemePreference } =
      await mountThemeProvider(null);

    expect(probe().textContent).toBe("light:light");

    fireEvent.click(probe());
    expect(probe().textContent).toBe("dark:dark");
    expect(writeStoredThemePreference).toHaveBeenCalledWith("dark");

    await hydrate("light");

    expect(probe().textContent).toBe("dark:dark");
  });

  describe("day-mode default", () => {
    it("native > given nothing stored and a dark OS > then stays light", async () => {
      rn.scheme = "dark";
      const { probe, hydrate } = await mountThemeProvider(null);

      expect(probe().textContent).toBe("light:light");
      await hydrate();
      expect(probe().textContent).toBe("light:light");
    });

    it("native > given a stored dark choice > then honours it once hydrated", async () => {
      const { probe, hydrate } = await mountThemeProvider("dark");

      await hydrate();
      expect(probe().textContent).toBe("dark:dark");
    });

    it("native > given a stored system choice and a dark OS > then follows the OS", async () => {
      rn.scheme = "dark";
      const { probe, hydrate } = await mountThemeProvider("system");

      await hydrate();
      expect(probe().textContent).toBe("system:dark");
    });

    it("web > given nothing stored and a dark OS > then paints light from the first render", async () => {
      rn.Platform.OS = "web";
      rn.scheme = "dark";
      const { probe } = await mountThemeProvider(null);

      expect(probe().textContent).toBe("light:light");
    });

    it("web > given a stored dark choice > then honours it from the first render", async () => {
      rn.Platform.OS = "web";
      const { probe } = await mountThemeProvider("dark");

      expect(probe().textContent).toBe("dark:dark");
    });

    it("web > given a stored system choice and a dark OS > then follows the OS from the first render", async () => {
      rn.Platform.OS = "web";
      rn.scheme = "dark";
      const { probe } = await mountThemeProvider("system");

      expect(probe().textContent).toBe("system:dark");
    });
  });
});
