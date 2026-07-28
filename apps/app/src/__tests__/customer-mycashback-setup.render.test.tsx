import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileMyCashbackLinkSection } from "@mobile/components/ProfileMyCashbackLinkSection";
import { CustomerMyCashbackSetupScreen } from "@mobile/screens/CustomerMyCashbackSetupScreen";

const accountDataSource = vi.hoisted(() => ({ current: "backend" as string }));
const liveLinkedAccounts = vi.hoisted(() => ({
  current: [] as Array<{ id: string; masked: string }>,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: accountDataSource.current }),
}));

vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => liveLinkedAccounts.current,
}));

vi.mock("@mobile/components/AccountPageShell", () => ({
  AccountPageShell: ({ children }: { children: React.ReactNode }) =>
    createElement("div", { "data-testid": "account-shell" }, children),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ username: "Jan" }),
}));

function renderSetup(): ReturnType<typeof render> {
  const screenEl: ReactElement = createElement(CustomerMyCashbackSetupScreen);
  return render(createElement(ToastProvider, {}, screenEl));
}

function renderLinkSection(): ReturnType<typeof render> {
  return render(
    createElement(ToastProvider, {}, createElement(ProfileMyCashbackLinkSection)),
  );
}

describe("CustomerMyCashbackSetupScreen (#1119)", () => {
  beforeEach(() => {
    accountDataSource.current = "backend";
    liveLinkedAccounts.current = [];
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("setup > given the page > then shows title, intro, and link section", () => {
    renderSetup();
    expect(screen.getByText("MyCashBack Setup")).toBeTruthy();
    expect(
      screen.getByText(
        "Link your MyCashBack account to recover your cashback balance in GoGoCash — works for every sign-in method.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Have you ever had an account(s) with MyCashBack?")).toBeTruthy();
    expect(screen.getByText("Link your account here !!")).toBeTruthy();
  });

  it("link section > given claim dark > then Link CTA does not navigate to the wizard", () => {
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "false");
    accountDataSource.current = "backend";
    renderLinkSection();
    expect(screen.queryByRole("link", { name: "Link your account here !!" })).toBeNull();
  });

  it("link section > given API-linked rows > then shows masked Linked rows", () => {
    liveLinkedAccounts.current = [
      { id: "665f0a1b2c3d4e5f67890123", masked: "***5678" },
    ];
    renderLinkSection();
    expect(screen.getByText("***5678")).toBeTruthy();
    expect(screen.getByText("Linked")).toBeTruthy();
  });
});
