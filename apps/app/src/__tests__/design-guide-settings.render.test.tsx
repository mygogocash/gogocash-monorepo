import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { SettingsGuide, type SettingsGuideProps } from "@mobile/screens/guide/settings/SettingsGuide";
import { communityItems, pushRowState } from "@mobile/screens/guide/settings/settingsGuideModel";

/*
 * Account Settings, look A round 2 (SetA2 / SetA3, owner 2026-10-17): General
 * (language, country, the display pictures), Notifications, Security, My data,
 * Join our Community, then the red Delete account row. No menu-bar row.
 */
function props(overrides: Partial<SettingsGuideProps> = {}): SettingsGuideProps {
  return {
    community: communityItems(),
    country: { flag: "🇹🇭", locked: false, onPick: vi.fn(), options: [{ flag: "🇹🇭", label: "Thailand", value: "TH" }, { flag: "🇻🇳", label: "Vietnam", value: "VN" }], picked: "TH", value: "Thailand" },
    deletion: { checking: false, onDelete: vi.fn() },
    email: { disabled: false, on: true, onToggle: vi.fn(), sub: null },
    language: { onPick: vi.fn(), picked: "en", value: "English" },
    look: { onPick: vi.fn(), value: "light" },
    onBack: vi.fn(),
    onDownload: vi.fn(),
    onOpenCommunity: vi.fn(),
    onTerms: vi.fn(),
    push: { ...pushRowState("disabled", false), onPress: vi.fn() },
    scheduled: null,
    signOut: { onConfirm: vi.fn(async () => true), pending: false },
    ...overrides,
  };
}

describe("Account Settings look A · page", () => {
  it("page > given the drawing > shows the five sections in order and no menu-bar setting", () => {
    render(createElement(SettingsGuide, props()));
    const headings = screen.getAllByRole("heading").map((node) => node.textContent);
    expect(headings).toEqual(["Account Settings", "General", "Notifications", "Security", "My data", "Join our Community"]);
    expect(screen.queryByText(/navigation bar|menu bar/i)).toBeNull();
  });

  it("language > given the row tapped > the sheet lists only ไทย and English and a pick reports it", () => {
    const language = { onPick: vi.fn(), picked: "th", value: "ไทย" };
    render(createElement(SettingsGuide, props({ language })));
    fireEvent.click(screen.getByRole("button", { name: "Language" }));
    const sheet = screen.getByTestId("settings-guide-language-sheet");
    expect(within(sheet).getAllByRole("radio").map((node) => node.getAttribute("aria-label"))).toEqual(["ไทย", "English"]);
    fireEvent.click(within(sheet).getByRole("radio", { name: "English" }));
    expect(language.onPick).toHaveBeenCalledWith("en");
  });

  it("country > given the row tapped > the sheet lists the countries and a pick reports it", () => {
    const country = { ...props().country, onPick: vi.fn() };
    render(createElement(SettingsGuide, props({ country })));
    fireEvent.click(screen.getByRole("button", { name: "Country" }));
    fireEvent.click(within(screen.getByTestId("settings-guide-country-sheet")).getByRole("radio", { name: "Vietnam" }));
    expect(country.onPick).toHaveBeenCalledWith("VN");
  });

  it("country > given the account sets the country > the row shows it and opens nothing", () => {
    render(createElement(SettingsGuide, props({ country: { ...props().country, locked: true } })));
    expect(screen.queryByRole("button", { name: "Country" })).toBeNull();
    expect(screen.getByText("Thailand")).toBeTruthy();
  });

  it("display > given Dark tapped > reports dark; the picked tile reads as picked", () => {
    const look = { onPick: vi.fn(), value: "light" as const };
    render(createElement(SettingsGuide, props({ look })));
    expect(screen.getByRole("radio", { name: "Light" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(look.onPick).toHaveBeenCalledWith("dark");
  });

  it("notifications > given email on > the row reads on and a tap turns it off", () => {
    const email = { disabled: false, on: true, onToggle: vi.fn(), sub: null };
    render(createElement(SettingsGuide, props({ email })));
    const row = screen.getByRole("switch", { name: "Notifications via Email" });
    expect(row.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(row);
    expect(email.onToggle).toHaveBeenCalledWith(false);
  });

  it("notifications > given phone alerts blocked > says so under the row and a tap runs its action", () => {
    const push = { ...pushRowState("denied", false), onPress: vi.fn() };
    render(createElement(SettingsGuide, props({ push })));
    expect(screen.getByText("Turned off in your device settings")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Notifications on your phone" }));
    expect(push.onPress).toHaveBeenCalledTimes(1);
  });

  it("notifications > given LINE > shows Coming soon and is not a control", () => {
    render(createElement(SettingsGuide, props()));
    expect(screen.getByText("Notifications via LINE")).toBeTruthy();
    expect(screen.getByText("Coming soon")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Notifications via LINE" })).toBeNull();
  });

  it("security > given Sign out everywhere > a sheet asks first and Yes runs it", () => {
    const signOut = { onConfirm: vi.fn(async () => true), pending: false };
    render(createElement(SettingsGuide, props({ signOut })));
    fireEvent.click(screen.getByRole("button", { name: "Sign out everywhere" }));
    expect(signOut.onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText("Sign out everywhere?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Yes, sign out everywhere" }));
    expect(signOut.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("my data > given the two rows > Download asks for the export and Terms opens the terms", () => {
    const onDownload = vi.fn();
    const onTerms = vi.fn();
    render(createElement(SettingsGuide, props({ onDownload, onTerms })));
    fireEvent.click(screen.getByRole("button", { name: "Download my data" }));
    fireEvent.click(screen.getByRole("link", { name: "Terms of Service" }));
    expect(onDownload).toHaveBeenCalledTimes(1);
    expect(onTerms).toHaveBeenCalledTimes(1);
  });

  it("community > given the grid > X opens its address and Facebook, with none yet, opens nothing", () => {
    const onOpenCommunity = vi.fn();
    render(createElement(SettingsGuide, props({ onOpenCommunity })));
    fireEvent.click(screen.getByRole("link", { name: "X" }));
    expect(onOpenCommunity).toHaveBeenCalledWith("https://x.com/mygogocash");
    expect(screen.queryByRole("link", { name: "Facebook" })).toBeNull();
    expect(screen.getByText("Facebook")).toBeTruthy();
  });

  it("delete > given no deletion pending > the red row starts it", () => {
    const deletion = { checking: false, onDelete: vi.fn() };
    render(createElement(SettingsGuide, props({ deletion })));
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(deletion.onDelete).toHaveBeenCalledTimes(1);
  });

  it("delete > given a deletion already scheduled > the top card shows the date and Keep account; the red row is gone", () => {
    const scheduled = { date: "16 Nov 2026", onKeep: vi.fn(), pending: false };
    render(createElement(SettingsGuide, props({ scheduled })));
    expect(screen.getByText("Account deletion scheduled")).toBeTruthy();
    expect(screen.getByText("Permanently deleted on 16 Nov 2026")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep account" }));
    expect(scheduled.onKeep).toHaveBeenCalledTimes(1);
  });
});
