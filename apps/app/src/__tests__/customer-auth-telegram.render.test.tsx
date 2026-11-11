import { createElement, type ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => "/login",
  useLocalSearchParams: () => ({}),
  useFocusEffect: () => undefined,
}));

// The popup and the API call are the two seams; the screen's own rules run for real.
const requestTelegramLogin = vi.fn();
const exchangeTelegramAuth = vi.fn();
vi.mock("@mobile/auth/telegramLogin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/auth/telegramLogin")>()),
  exchangeTelegramAuth: (...args: unknown[]) => exchangeTelegramAuth(...args),
  requestTelegramLogin: (...args: unknown[]) => requestTelegramLogin(...args),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerAuthScreen } from "@mobile/screens/CustomerAuthScreen";
import {
  peekPendingAgeAttestation,
  peekPendingPrivacyAcceptance,
  resetPendingAgeAttestationForTests,
} from "@mobile/auth/pendingAgeAttestation";

const PRIVACY_BOX =
  "I have read and understand Privacy Notice and Terms of Service";
const AGE_BOX =
  "I confirm I am at least 20 years of age and have legal capacity to enter into a binding contract under Thai law.";

type PendingConsent = { age: boolean; privacy: boolean };
const HELD: PendingConsent = { age: true, privacy: true };
const DROPPED: PendingConsent = { age: false, privacy: false };
const pendingConsent = (): PendingConsent => ({
  age: peekPendingAgeAttestation(),
  privacy: peekPendingPrivacyAcceptance(),
});
const tickedBoxes = () => ({
  age: screen
    .getByRole("checkbox", { name: AGE_BOX })
    .getAttribute("aria-checked"),
  privacy: screen
    .getByRole("checkbox", { name: PRIVACY_BOX })
    .getAttribute("aria-checked"),
});

function renderLogin() {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerAuthScreen, { mode: "login" }),
    ),
  );
}

function tickBothBoxes() {
  fireEvent.click(screen.getByRole("checkbox", { name: PRIVACY_BOX }));
  fireEvent.click(screen.getByRole("checkbox", { name: AGE_BOX }));
}

// #5166: Telegram's widget is a popup, so unlike LINE and Google it never
// redirects. Every end of the attempt without a session drops the parked ticks,
// or the next person who opens sign-in in this tab finds both boxes ticked.
describe("CustomerAuthScreen: Telegram sign-in and the pending consent flags (#5166)", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_ACCOUNT_DATA_SOURCE", "backend");
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "8471948428");
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPendingAgeAttestationForTests();
    requestTelegramLogin.mockReset();
    exchangeTelegramAuth.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetPendingAgeAttestationForTests();
  });

  it("given the API refuses the Telegram sign-in > both pending flags are dropped, and the next mount shows both boxes unticked", async () => {
    requestTelegramLogin.mockResolvedValue({
      auth_date: 1_790_000_000,
      first_name: "Malee",
      hash: "telegram-hash",
      id: 4242,
    });
    const seen: PendingConsent[] = [];
    exchangeTelegramAuth.mockImplementation(async () => {
      seen.push(pendingConsent());
      throw new Error("Telegram sign-in refused");
    });

    const { unmount } = renderLogin();
    tickBothBoxes();
    fireEvent.click(screen.getByRole("button", { name: "Telegram" }));

    await waitFor(() => {
      expect(exchangeTelegramAuth).toHaveBeenCalledOnce();
    });
    expect(exchangeTelegramAuth).toHaveBeenCalledWith(
      expect.objectContaining({ ageAttested: true }),
    );
    // Held while the exchange was answering, or the drop below proves nothing.
    expect(seen).toEqual([HELD]);
    await waitFor(() => {
      expect(pendingConsent()).toEqual(DROPPED);
    });

    unmount();
    renderLogin();
    expect(tickedBoxes()).toEqual({ age: "false", privacy: "false" });
  });

  it("given the member closes the Telegram popup > both pending flags are dropped and the API is never called", async () => {
    const seen: PendingConsent[] = [];
    requestTelegramLogin.mockImplementation(async () => {
      seen.push(pendingConsent());
      throw Object.assign(new Error("Telegram popup closed"), {
        code: "auth/popup-closed-by-user",
      });
    });

    renderLogin();
    tickBothBoxes();
    fireEvent.click(screen.getByRole("button", { name: "Telegram" }));

    await waitFor(() => {
      expect(requestTelegramLogin).toHaveBeenCalledOnce();
    });
    expect(seen).toEqual([HELD]);
    await waitFor(() => {
      expect(pendingConsent()).toEqual(DROPPED);
    });
    expect(exchangeTelegramAuth).not.toHaveBeenCalled();
  });
});
