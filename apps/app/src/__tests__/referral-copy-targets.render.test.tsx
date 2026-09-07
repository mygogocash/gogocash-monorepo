import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const clipboardWrites: string[] = [];

vi.mock("@mobile/lib/clipboard", () => ({
  copyToClipboard: async (text: string) => {
    clipboardWrites.push(text);
    return true;
  },
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";
import { profileInviteUrl } from "@mobile/design/webDesignParity";

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        FavoriteBrandsProvider,
        {},
        createElement(ToastProvider, {}, createElement(CustomerReferralScreen)),
      ),
    ),
  );
}

describe("referral copy targets (#2347)", () => {
  beforeEach(() => {
    clipboardWrites.length = 0;
  });

  it("Copy referral code copies the short code and confirms on that box", async () => {
    renderScreen();
    const codeButton = screen.getByLabelText("Copy referral code");
    const linkButton = screen.getByLabelText("Copy referral link");
    const expectedCode = (
      profileInviteUrl.split("/").pop() ?? ""
    ).toUpperCase();

    expect(codeButton.textContent).toContain(expectedCode);
    fireEvent.click(codeButton);

    await waitFor(() => {
      expect(clipboardWrites.at(-1)).toBe(expectedCode);
    });
    expect(clipboardWrites.at(-1)).not.toMatch(/^https?:\/\//);
    expect(codeButton.textContent).toContain("Copied!");
    expect(linkButton.textContent).not.toContain("Copied!");
    expect(linkButton.textContent).toMatch(/Invite link/i);
  });

  it("Copy referral link still copies the invite URL and confirms on the link box", async () => {
    renderScreen();
    const codeButton = screen.getByLabelText("Copy referral code");
    const linkButton = screen.getByLabelText("Copy referral link");
    const expectedCode = (
      profileInviteUrl.split("/").pop() ?? ""
    ).toUpperCase();

    fireEvent.click(linkButton);

    await waitFor(() => {
      expect(clipboardWrites.at(-1)).toBe(profileInviteUrl);
    });
    expect(linkButton.textContent).toContain("Copied!");
    expect(codeButton.textContent).toContain(expectedCode);
    expect(codeButton.textContent).not.toContain("Copied!");
  });
});
