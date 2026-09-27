import { act, fireEvent, screen } from "@testing-library/react";
import { Appearance, Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppearanceSection } from "@mobile/components/AppearanceSection";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import type { ThemePreference } from "@mobile/theme/themePreference";
import * as themeStorage from "@mobile/theme/themePreferenceStorage";

// Only this test's ThemeProvider may own the preference, so bypass the harness wrapper.
const { render } = await vi.importActual<
  typeof import("@testing-library/react")
>("@testing-library/react");
const originalPlatform = Platform.OS;
afterEach(() => {
  Platform.OS = originalPlatform;
  vi.restoreAllMocks();
});

function radio(name: string): HTMLElement {
  return screen.getByRole("radio", { name });
}

function renderAppearance(stored: ThemePreference | null) {
  vi.spyOn(Appearance, "getColorScheme").mockReturnValue("dark");
  vi.spyOn(themeStorage, "readStoredThemePreferenceSync").mockReturnValue(
    stored,
  );
  const write = vi
    .spyOn(themeStorage, "writeStoredThemePreference")
    .mockResolvedValue(undefined);
  render(
    <ThemeProvider>
      <AppearanceSection />
    </ThemeProvider>,
  );
  return { write };
}

describe("Appearance settings (day-mode default)", () => {
  it("given nothing stored on a dark OS > then Light is the selected option", () => {
    Platform.OS = "web";
    renderAppearance(null);

    expect(radio("Light").getAttribute("aria-checked")).toBe("true");
    expect(radio("System default").getAttribute("aria-checked")).toBe("false");
    expect(radio("Dark").getAttribute("aria-checked")).toBe("false");
  });

  it("given a stored dark choice > then Dark stays selected", () => {
    Platform.OS = "web";
    renderAppearance("dark");

    expect(radio("Dark").getAttribute("aria-checked")).toBe("true");
    expect(radio("Light").getAttribute("aria-checked")).toBe("false");
  });

  it("given the member picks System > then it is selected and persisted", async () => {
    Platform.OS = "web";
    const { write } = renderAppearance(null);

    await act(async () => {
      fireEvent.click(radio("System default"));
    });

    expect(radio("System default").getAttribute("aria-checked")).toBe("true");
    expect(radio("Light").getAttribute("aria-checked")).toBe("false");
    expect(write).toHaveBeenCalledWith("system");
  });
});
