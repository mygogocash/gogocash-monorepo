import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import { getLoadedThaiPostcodeLookup } from "@mobile/data/thaiPostalLookupLoader";
import type { MobileSession } from "@mobile/auth/session";

// The Thai postcode dataset (82 KB) used to load with the profile tab. It now
// loads on the first postcode input. This file runs in its own module graph,
// so "not loaded yet" below really means nothing on the way here loaded it.

const session = {
  _id: "user-1",
  access_token: "token",
  email: "member@example.test",
  username: "Member",
} as unknown as MobileSession;

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "fixtures");
});

describe("Profile postcode lookup loads on first input", () => {
  it("opens the form and picks Thailand without loading the dataset, then fills State and City after the first postcode", async () => {
    render(
      createElement(
        ToastProvider,
        {},
        createElement(ProfileInfoPanel, { session }),
      ),
    );

    fireEvent.click(screen.getByText("Edit"));
    fireEvent.click(screen.getByLabelText("Country"));
    fireEvent.click(await screen.findByText("Thailand"));
    await waitFor(() => {
      expect(screen.getByLabelText("Country").textContent).toContain("Thailand");
    });

    // Rendering the panel and choosing a country must not pull the dataset in.
    expect(getLoadedThaiPostcodeLookup()).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Zip Code"), {
      target: { value: "50000" },
    });

    // While the dataset is on its way the fields show their placeholders: the
    // same harmless state as an unfinished postcode, never a stale region.
    expect(screen.getByLabelText("State").textContent).toBe("State");
    expect(screen.getByLabelText("City").textContent).toBe("City");

    await waitFor(() => {
      expect(screen.getByLabelText("State").textContent).toContain("Chiang Mai");
    });
    expect(screen.getByLabelText("City").textContent).toContain(
      "Mueang Chiang Mai",
    );
    expect(getLoadedThaiPostcodeLookup()).not.toBeNull();
  });
});
