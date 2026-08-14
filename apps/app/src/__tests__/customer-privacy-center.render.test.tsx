import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { _resetConsentCacheForTesting } from "@mobile/pdpa/cookieConsentStorage";
import { CustomerPrivacyCenterScreen } from "@mobile/screens/CustomerPrivacyCenterScreen";

// Render coverage for the PDPA Consent Preferences screen (/privacy-center) — parity with
// the Next.js privacy-center page. This screen previously had NO dedicated test. It mounts
// the screen (react-native -> react-native-web, happy-dom) and asserts the real consent
// copy + the accept-all control, plus a source signal that it draws its design from the
// shared webPrivacyCenterPage parity module (not hardcoded strings).
const privacyCenterSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerPrivacyCenterScreen.tsx"),
  "utf8",
);

describe("CustomerPrivacyCenterScreen (render)", () => {
  beforeEach(() => {
    _resetConsentCacheForTesting();
    window.localStorage.clear();
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
  });

  it("mounts without throwing under the harness", () => {
    expect(() => render(createElement(CustomerPrivacyCenterScreen))).not.toThrow();
  });

  it("renders the consent-preferences copy + the accept-all control + optional toggles", () => {
    render(createElement(CustomerPrivacyCenterScreen));
    expect(screen.getByText("Consent preferences")).toBeTruthy();
    expect(screen.getByText("Get the full GoGoCash experience")).toBeTruthy();
    expect(screen.getByText("Accept all optional consents")).toBeTruthy();
    expect(screen.getByText("Optional data uses")).toBeTruthy();
    expect(screen.getByText("Marketing analytics")).toBeTruthy();
    expect(screen.getByText("Session replay")).toBeTruthy();
    expect(screen.getByText("B2B aggregated insights")).toBeTruthy();
    // #959 Option A: only B2B remains as unavailable; AI scoring purpose removed.
    expect(
      screen.getAllByText(
        "Not offered yet — we do not record a consent decision for this use.",
      ).length,
    ).toBe(1);
    expect(screen.queryByText("AI credit scoring")).toBeNull();
  });

  it("accept all > then POSTs schema-backed consents including session_replay", async () => {
    const fetchMock = vi.mocked(globalThis.fetch);
    render(createElement(CustomerPrivacyCenterScreen));

    fireEvent.click(
      screen.getByRole("button", { name: "Accept all optional consents" }),
    );

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/\/pdpa\/consent$/),
        expect.objectContaining({ method: "POST" }),
      );
    });
    const consentCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/pdpa/consent"),
    );
    const body = JSON.parse(String((consentCall?.[1] as RequestInit | undefined)?.body));
    expect(body.method).toBe("PRIVACY_CENTER");
    expect(body.purposes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purposeCode: "product_analytics",
          granted: true,
        }),
        expect.objectContaining({
          purposeCode: "marketing_analytics",
          granted: true,
        }),
        expect.objectContaining({
          purposeCode: "session_replay",
          granted: true,
        }),
      ]),
    );
  });
});

describe("CustomerPrivacyCenterScreen (web parity source signals)", () => {
  it("draws its design from the shared webPrivacyCenterPage module + the locked frame", () => {
    expect(privacyCenterSource).toContain("webPrivacyCenterPage");
    // 2026-08-14: the shell is reached THROUGH ProfileSubPageFrame now.
    expect(privacyCenterSource).toContain("ProfileSubPageFrame");
    expect(privacyCenterSource).toContain("useConsentStore");
    expect(privacyCenterSource).toContain("unavailablePurposes");
  });

  it("routes the purpose list and the accept-all grants through the platform resolver", () => {
    // App Review 5.1.2(i) (2026-08-13): the marketing row says "advertising
    // measurement cookies" and sits one tap behind the consent prompt, so native
    // hides it. The `session_replay` grant literal that used to be inlined in
    // this screen's onAcceptAll now lives in pdpa/consentBannerCopy.ts, which is
    // what makes the per-platform grant set possible — assert the wiring here
    // and the values in consent-banner-copy.test.ts.
    expect(privacyCenterSource).toContain("resolvePrivacyCenterPurposes");
    expect(privacyCenterSource).toContain("resolvePrivacyCenterAcceptAllGrants");
    expect(privacyCenterSource).toContain("resolvePrivacyCenterHeroHint");
    // The screen must not re-inline a hardcoded grant set behind the resolver.
    expect(privacyCenterSource).not.toContain("session_replay: true");
  });
});
