import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

/** Every haptic moment the page names, in order with the switch callbacks. */
const events = vi.hoisted(() => [] as string[]);
vi.mock("@mobile/lib/hapticMoment", () => ({
  playHaptic: (moment: string) => {
    events.push(`haptic:${moment}`);
  },
}));

import { SettingsGuide, type SettingsGuideProps } from "@mobile/screens/guide/settings/SettingsGuide";
import { communityItems, promosRowState, pushRowState } from "@mobile/screens/guide/settings/settingsGuideModel";

/*
 * Account Settings, look A round 2 (SetA2 / SetA3, owner 2026-10-17): General
 * (language, country, the display pictures), Notifications, Security, My data,
 * Join our Community, then the red Delete account row.
 *
 * Owner, 2026-10-18: bring back what today's page has and the drawing left
 * out — the navigation bar choice, device permissions, change or reset the
 * password, Face ID unlock and GoGoPass — each shown only when it applies.
 */
function props(overrides: Partial<SettingsGuideProps> = {}): SettingsGuideProps {
  return {
    community: communityItems(),
    biometric: null,
    country: { flag: "🇹🇭", locked: false, onPick: vi.fn(), options: [{ flag: "🇹🇭", label: "Thailand", value: "TH" }, { flag: "🇻🇳", label: "Vietnam", value: "VN" }], picked: "TH", value: "Thailand" },
    deletion: { checking: false, onDelete: vi.fn() },
    email: { disabled: false, on: true, onToggle: vi.fn(), sub: null },
    hapticFeedback: null,
    language: { onPick: vi.fn(), picked: "en", value: "English" },
    line: null,
    look: { onPick: vi.fn(), value: "light" },
    membership: null,
    navigation: {
      onPick: vi.fn(),
      options: [
        { label: "Country default", value: "country" },
        { label: "3 tabs", value: "3" },
        { label: "5 tabs", value: "5" },
      ],
      picked: "country",
      value: "Country default",
    },
    onBack: vi.fn(),
    onDownload: vi.fn(),
    onOpenCommunity: vi.fn(),
    onTerms: vi.fn(),
    password: null,
    permissions: { onPress: vi.fn(), rows: [] },
    promos: { ...promosRowState({ available: true, comingSoon: false, enabled: false }, true, false), onToggle: vi.fn() },
    push: { ...pushRowState("disabled", false), onPress: vi.fn() },
    scheduled: null,
    signOut: { onConfirm: vi.fn(async () => true), pending: false },
    ...overrides,
  };
}

describe("Account Settings look A · page", () => {
  it("page > given nothing optional applies > the drawn sections in order, with the navigation bar under General", () => {
    render(createElement(SettingsGuide, props()));
    const headings = screen.getAllByRole("heading").map((node) => node.textContent);
    expect(headings).toEqual(["Account Settings", "General", "Notifications", "Security", "My data", "Join our Community"]);
    expect(screen.queryByText("Device permissions")).toBeNull();
    expect(screen.queryByText("Your Subscription")).toBeNull();
    expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Unlock with Face ID or fingerprint" })).toBeNull();
  });

  it("page > given every optional part applies > Device permissions after Notifications and Your Subscription after Security", () => {
    render(
      createElement(
        SettingsGuide,
        props({
          biometric: { on: false, onToggle: vi.fn(), pending: false },
          membership: { manage: null, onOpen: vi.fn() },
          password: { kind: "reset", onSend: vi.fn(), pending: false },
          permissions: { onPress: vi.fn(), rows: [{ action: "none", hint: null, id: "notifications", label: "Notifications", status: "Allowed" }] },
        }),
      ),
    );
    const headings = screen.getAllByRole("heading").map((node) => node.textContent);
    expect(headings).toEqual([
      "Account Settings",
      "General",
      "Notifications",
      "Device permissions",
      "Security",
      "Your Subscription",
      "My data",
      "Join our Community",
    ]);
  });

  it("navigation bar > given the row tapped > the sheet offers country default, 3 or 5 tabs and a pick reports it", () => {
    const navigation = { ...props().navigation, onPick: vi.fn() };
    render(createElement(SettingsGuide, props({ navigation })));
    const row = screen.getByRole("button", { name: "Navigation bar" });
    expect(row.textContent).toContain("Country default");
    fireEvent.click(row);
    const sheet = screen.getByTestId("settings-guide-navigation-sheet");
    expect(sheet.textContent).toContain("Choose 3 tabs or 5. Hidden items stay in Profile.");
    expect(within(sheet).getAllByRole("radio").map((node) => node.getAttribute("aria-label"))).toEqual(["Country default", "3 tabs", "5 tabs"]);
    fireEvent.click(within(sheet).getByRole("radio", { name: "5 tabs" }));
    expect(navigation.onPick).toHaveBeenCalledWith("5");
  });

  it("device permissions > given each kind of row > not asked yet offers Allow, a set one offers Open settings, an unusable one is still", () => {
    const permissions = {
      onPress: vi.fn(),
      rows: [
        { action: "none" as const, hint: null, id: "notifications", label: "Notifications", status: "Not in this app version yet" },
        { action: "ask" as const, hint: null, id: "media", label: "Camera & photos", status: "Not asked yet" },
        { action: "openSettings" as const, hint: null, id: "tracking", label: "App tracking", status: "Turned off" },
      ],
    };
    render(createElement(SettingsGuide, props({ permissions })));
    expect(screen.queryByRole("button", { name: "Notifications" })).toBeNull();
    const media = screen.getByRole("button", { name: "Camera & photos" });
    expect(media.textContent).toContain("Allow");
    const tracking = screen.getByRole("button", { name: "App tracking" });
    expect(tracking.textContent).toContain("Open settings");
    fireEvent.click(media);
    fireEvent.click(tracking);
    expect(permissions.onPress.mock.calls).toEqual([["media"], ["tracking"]]);
  });

  it("password > given this phone can change it > the row opens Personal Information's pop-up: current password, then the new one twice", async () => {
    const actions = { change: vi.fn(async () => true), confirmCurrent: vi.fn(async () => "ok" as const), onForgot: vi.fn() };
    render(createElement(SettingsGuide, props({ password: { kind: "change", actions } })));
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByTestId("profile-info-password-sheet")).toBeTruthy();
    fireEvent.change(screen.getByTestId("profile-info-password-current"), { target: { value: "old-pass" } });
    fireEvent.click(screen.getByTestId("profile-info-password-confirm"));
    await vi.waitFor(() => expect(actions.confirmCurrent).toHaveBeenCalledWith("old-pass"));
    fireEvent.change(await screen.findByTestId("profile-info-password-new"), { target: { value: "s3cret!!" } });
    fireEvent.change(screen.getByTestId("profile-info-password-again"), { target: { value: "s3cret!!" } });
    fireEvent.click(screen.getByTestId("profile-info-password-save"));
    await vi.waitFor(() => expect(actions.change).toHaveBeenCalledWith("s3cret!!"));
    await vi.waitFor(() => expect(screen.queryByTestId("profile-info-password-sheet")).toBeNull());
  });

  it("password > given a reset link instead > the row explains it and a tap sends the email", () => {
    const onSend = vi.fn();
    render(createElement(SettingsGuide, props({ password: { kind: "reset", onSend, pending: false } })));
    expect(screen.queryByRole("button", { name: "Change password" })).toBeNull();
    const row = screen.getByRole("button", { name: "Send a password reset email" });
    expect(row.textContent).toContain("We'll email a link to change the password for this account.");
    fireEvent.click(row);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("face id > given the device supports it > a switch shows its state and a tap asks to change it", () => {
    const biometric = { on: false, onToggle: vi.fn(), pending: false };
    render(createElement(SettingsGuide, props({ biometric })));
    const row = screen.getByRole("switch", { name: "Unlock with Face ID or fingerprint" });
    expect(row.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(row);
    expect(biometric.onToggle).toHaveBeenCalledWith(true);
  });

  it("gogopass > given GoGoPass is in this app > Open GoGoPass opens it", () => {
    const membership = { manage: null, onOpen: vi.fn() };
    render(createElement(SettingsGuide, props({ membership })));
    const row = screen.getByRole("link", { name: "Open GoGoPass" });
    expect(row.textContent).toContain("Review your GoGoPass plan, restore purchases, or manage an active subscription.");
    fireEvent.click(row);
    expect(membership.onOpen).toHaveBeenCalledTimes(1);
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

  it("notifications > given a LINE sender and a linked account > LINE is a switch and a tap turns it on", () => {
    const line = { disabled: false, on: false, onToggle: vi.fn(), sub: null };
    render(createElement(SettingsGuide, props({ line })));
    expect(screen.queryByText("Coming soon")).toBeNull();
    const row = screen.getByRole("switch", { name: "Notifications via LINE" });
    expect(row.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(row);
    expect(line.onToggle).toHaveBeenCalledWith(true);
  });

  it("notifications > given a LINE sender but no linked account > the switch is off and says how to link", () => {
    const line = { disabled: true, on: false, onToggle: vi.fn(), sub: "Link your LINE account in Profile to turn this on" };
    render(createElement(SettingsGuide, props({ line })));
    expect(screen.getByText("Link your LINE account in Profile to turn this on")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Notifications via LINE" }));
    expect(line.onToggle).not.toHaveBeenCalled();
  });

  it("notifications > given promotions off > the last row says what it covers and a tap turns it on", () => {
    const promos = { ...promosRowState({ available: true, comingSoon: false, enabled: false }, true, false), onToggle: vi.fn() };
    render(createElement(SettingsGuide, props({ promos })));
    const row = screen.getByRole("switch", { name: "Promotions and news" });
    expect(row.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Deals and news from GoGoCash. Account updates always come.")).toBeTruthy();
    fireEvent.click(row);
    expect(promos.onToggle).toHaveBeenCalledWith(true);
  });

  it("haptics > given the switch on a phone > it sits last in General, under Navigation bar, and says what it does", () => {
    render(createElement(SettingsGuide, props({ hapticFeedback: { on: true, onToggle: vi.fn() } })));
    const row = screen.getByRole("switch", { name: "Haptics" });
    expect(row.getAttribute("aria-checked")).toBe("true");
    expect(row.textContent).toContain("Vibrate on taps and results");
    const general = screen.getByRole("button", { name: "Navigation bar" }).parentElement;
    expect(general?.contains(row)).toBe(true);
    const order = Array.from(general?.children ?? []);
    expect(order.indexOf(row)).toBe(order.length - 1);
  });

  it("haptics > given the switch off > turning it on switches first, then ticks once", () => {
    events.length = 0;
    const onToggle = vi.fn((next: boolean) => events.push(`toggle:${next}`));
    render(createElement(SettingsGuide, props({ hapticFeedback: { on: false, onToggle } })));
    fireEvent.click(screen.getByRole("switch", { name: "Haptics" }));
    expect(events).toEqual(["toggle:true", "haptic:toggle"]);
  });

  it("haptics > given the switch on > turning it off is silent", () => {
    events.length = 0;
    const onToggle = vi.fn((next: boolean) => events.push(`toggle:${next}`));
    render(createElement(SettingsGuide, props({ hapticFeedback: { on: true, onToggle } })));
    fireEvent.click(screen.getByRole("switch", { name: "Haptics" }));
    expect(events).toEqual(["toggle:false"]);
  });

  it("haptics > given no switch offered (the web) > there is no row", () => {
    render(createElement(SettingsGuide, props()));
    expect(screen.queryByRole("switch", { name: "Haptics" })).toBeNull();
  });

  it("notifications > flipping a switch ticks valueChanged; a disabled row, opening the push primer and opening settings do not", () => {
    events.length = 0;
    const email = { disabled: false, on: true, onToggle: vi.fn(), sub: null };
    const line = { disabled: true, on: false, onToggle: vi.fn(), sub: "Link your LINE account in Profile to turn this on" };
    const promos = { ...promosRowState({ available: true, comingSoon: false, enabled: false }, true, false), onToggle: vi.fn() };
    const { unmount } = render(createElement(SettingsGuide, props({ email, line, promos })));
    fireEvent.click(screen.getByRole("switch", { name: "Notifications via Email" }));
    fireEvent.click(screen.getByRole("switch", { name: "Promotions and news" }));
    fireEvent.click(screen.getByRole("switch", { name: "Notifications via LINE" }));
    expect(events).toEqual(["haptic:toggle", "haptic:toggle"]);
    // Push on: opens the permission primer, not a flip. Push off: a flip.
    fireEvent.click(screen.getByRole("switch", { name: "Notifications on your phone" }));
    expect(events).toHaveLength(2);
    unmount();
    const push = { ...pushRowState("enabled", false), onPress: vi.fn() };
    render(createElement(SettingsGuide, props({ push })));
    fireEvent.click(screen.getByRole("switch", { name: "Notifications on your phone" }));
    expect(push.onPress).toHaveBeenCalledTimes(1);
    expect(events).toEqual(["haptic:toggle", "haptic:toggle", "haptic:toggle"]);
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

/*
 * #6058 task 4: every picker on the page ticks `segmentChange` when the choice
 * really changes, and the option already on stays silent. A sheet opening is
 * silent too: only the pick is felt.
 */
describe("Account Settings · pickers tick segmentChange", () => {
  /** A pick closes its sheet, so each pick opens the row again first. */
  function pick(row: string, sheetId: string, option: string) {
    fireEvent.click(screen.getByRole("button", { name: row }));
    fireEvent.click(within(screen.getByTestId(sheetId)).getByRole("radio", { name: option }));
  }

  it("display > given a different look > one tick, and the look already on is silent", () => {
    events.length = 0;
    render(createElement(SettingsGuide, props({ look: { onPick: vi.fn(), value: "light" } })));
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(events).toEqual([]);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(events).toEqual(["haptic:segmentChange"]);
  });

  it("language > given the sheet opened then a pick > opening is silent, the language already on is silent, another ticks once", () => {
    events.length = 0;
    render(createElement(SettingsGuide, props({ language: { onPick: vi.fn(), picked: "th", value: "ไทย" } })));
    fireEvent.click(screen.getByRole("button", { name: "Language" }));
    expect(events).toEqual([]);
    fireEvent.click(within(screen.getByTestId("settings-guide-language-sheet")).getByRole("radio", { name: "ไทย" }));
    expect(events).toEqual([]);
    pick("Language", "settings-guide-language-sheet", "English");
    expect(events).toEqual(["haptic:segmentChange"]);
  });

  it("country > given the country already on then another > only the other ticks", () => {
    events.length = 0;
    render(createElement(SettingsGuide, props()));
    pick("Country", "settings-guide-country-sheet", "Thailand");
    expect(events).toEqual([]);
    pick("Country", "settings-guide-country-sheet", "Vietnam");
    expect(events).toEqual(["haptic:segmentChange"]);
  });

  it("navigation bar > given the density already on then another > only the other ticks", () => {
    events.length = 0;
    render(createElement(SettingsGuide, props()));
    pick("Navigation bar", "settings-guide-navigation-sheet", "Country default");
    expect(events).toEqual([]);
    pick("Navigation bar", "settings-guide-navigation-sheet", "5 tabs");
    expect(events).toEqual(["haptic:segmentChange"]);
  });
});
