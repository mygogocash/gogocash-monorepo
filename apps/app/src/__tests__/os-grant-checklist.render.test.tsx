import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { type ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const peekOsGrantStatuses = vi.hoisted(() =>
  vi.fn(async () => ({
    notifications: "denied" as const,
    media: "granted" as const,
    usageAccess: null,
    tracking: null,
  })),
);

vi.mock("@mobile/consent/peekOsGrantStatuses", () => ({
  peekOsGrantStatuses,
}));

const openAppSettings = vi.hoisted(() =>
  vi.fn(async () => ({ ok: true, method: "linking_open_settings" as const })),
);

vi.mock("@mobile/lib/openAppSettings", () => ({
  openAppSettings,
}));

import { OsGrantChecklistSection } from "@mobile/components/OsGrantChecklistSection";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

const checklistSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../components/OsGrantChecklistSection.tsx",
  ),
  "utf8",
);
const privacySource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerPrivacyCenterScreen.tsx",
  ),
  "utf8",
);
const accountSettingsSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerAccountSettingsScreen.tsx",
  ),
  "utf8",
);
const gototrackSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/guide/gototrack/GoGoTrackGuide.tsx",
  ),
  "utf8",
);

function renderChecklist() {
  const props: ComponentProps<typeof OsGrantChecklistSection> = {
    platformOS: "ios",
  };
  return render(
    <ThemeProvider>
      <LocaleProvider>
        {/* happy-dom / rnw pins Platform.OS to web — pass ios so Open Settings
            recovery surfaces match native Account/Privacy behaviour. */}
        <OsGrantChecklistSection {...props} />
      </LocaleProvider>
    </ThemeProvider>,
  );
}

describe("OsGrantChecklistSection (render) (#2652)", () => {
  beforeEach(() => {
    peekOsGrantStatuses.mockReset();
    peekOsGrantStatuses.mockResolvedValue({
      notifications: "denied",
      media: "granted",
      usageAccess: null,
      tracking: null,
    });
    openAppSettings.mockReset();
    openAppSettings.mockResolvedValue({
      ok: true,
      method: "linking_open_settings",
    });
  });

  it("renders read-only rows and Open settings only for denied grants", async () => {
    renderChecklist();
    await waitFor(() => {
      expect(screen.getByTestId("os-grant-checklist")).toBeTruthy();
    });
    expect(screen.getByText("Device permissions")).toBeTruthy();
    expect(screen.getByText("Notifications")).toBeTruthy();
    expect(screen.getByText("Camera & photos")).toBeTruthy();
    expect(screen.getByText("Turned off")).toBeTruthy();
    expect(screen.getByText("Allowed")).toBeTruthy();
    expect(
      screen.getByTestId("os-grant-open-settings-notifications"),
    ).toBeTruthy();
    expect(screen.queryByTestId("os-grant-open-settings-media")).toBeNull();
  });

  it("opens notifications Settings via T2 helper when denied", async () => {
    renderChecklist();
    await waitFor(() => {
      expect(
        screen.getByTestId("os-grant-open-settings-notifications"),
      ).toBeTruthy();
    });
    fireEvent.click(screen.getByTestId("os-grant-open-settings-notifications"));
    await waitFor(() => {
      expect(openAppSettings).toHaveBeenCalledWith({
        surface: "notifications",
      });
    });
  });

  it("does not call request* permission APIs from the checklist source", () => {
    expect(checklistSource).not.toMatch(
      /requestPermissionsAsync|requestCameraPermissionsAsync|requestMediaLibraryPermissionsAsync|requestTrackingPermissionsAsync/,
    );
    expect(checklistSource).toContain("openAppSettings");
    expect(checklistSource).toContain("peekOsGrantStatuses");
  });
});

describe("Os grant checklist wiring (#2652)", () => {
  it("mounts the checklist on Privacy Center and Account Settings", () => {
    expect(privacySource).toContain("OsGrantChecklistSection");
    expect(accountSettingsSource).toContain("OsGrantChecklistSection");
  });

  it("GoGoTrack page > names Android's own settings screen, never a notification-settings label", () => {
    // The old permissions sub-page used the shared "Open settings" CTA; the
    // single GoGoTrack page (design approved 2026-10-23) names the screen it
    // opens, "Open Android settings", from its own copy table.
    expect(gototrackSource).toContain("COPY.allowButton");
    expect(gototrackSource).not.toMatch(
      /label=["']Open notification settings["']|Open Notification Settings/,
    );
  });
});
