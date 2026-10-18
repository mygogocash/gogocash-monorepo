import { describe, expect, it, vi } from "vitest";

import { buildOsGrantChecklistRows } from "@mobile/consent/osGrantChecklist";

import { SETTINGS_GUIDE_COPY as COPY } from "@mobile/screens/guide/settings/settingsGuideCopy";
import {
  GUIDE_LANGUAGES,
  communityItems,
  deletionDateWords,
  emailRowState,
  languageValue,
  lineRowState,
  promosRowState,
  pressGrantRow,
  pushRowState,
} from "@mobile/screens/guide/settings/settingsGuideModel";

/*
 * Account Settings look A (owner, 2026-10-17): the rules behind the drawn rows.
 */
describe("Account Settings look A · model", () => {
  it("language > given the sheet > only Thai and English, each with its other-language name", () => {
    expect(GUIDE_LANGUAGES).toEqual([
      { code: "th", label: "ไทย", sub: "Thai" },
      { code: "en", label: "English", sub: "อังกฤษ" },
    ]);
  });

  it("language > given the row value > shows the language's own name, Vietnamese included for members who chose it", () => {
    expect(languageValue("th")).toBe("ไทย");
    expect(languageValue("en")).toBe("English");
    expect(languageValue("vi")).toBe("Tiếng Việt");
  });

  it("deletion date > given Thai > a short Buddhist-year date as drawn", () => {
    expect(deletionDateWords("2026-11-16T10:00:00.000Z", "th")).toBe("16 พ.ย. 2569");
  });

  it("deletion date > given English > a short day-month-year date", () => {
    expect(deletionDateWords("2026-11-16T10:00:00.000Z", "en")).toBe("16 Nov 2026");
  });

  it("deletion date > given an unreadable value > shows it as it came rather than Invalid Date", () => {
    expect(deletionDateWords("soon", "th")).toBe("soon");
  });

  it("community > given today's 13 channels > keeps their order and links the seven with a known address", () => {
    const items = communityItems();
    expect(items.map((item) => item.id)).toEqual([
      "facebook",
      "instagram",
      "line",
      "youtube",
      "x",
      "telegram",
      "luma",
      "linkedin",
      "discord",
      "questn",
      "github",
      "angellist",
      "crunchbase",
    ]);
    const linked = Object.fromEntries(items.filter((item) => item.href).map((item) => [item.id, item.href]));
    expect(linked).toEqual({
      discord: "https://discord.gg/T9aydr2yFd",
      github: "https://github.com/mygogocash",
      line: "https://lin.ee/7om5sAr",
      linkedin: "https://www.linkedin.com/company/gogocash",
      telegram: "https://t.me/GoGoCashOfficialChannel",
      x: "https://x.com/mygogocash",
      youtube: "https://www.youtube.com/@mygogocash",
    });
  });

  it("phone alerts > given each status > the switch, the line under it and what a tap does", () => {
    expect(pushRowState("enabled", false)).toEqual({ action: "disable", busy: false, disabled: false, on: true, sub: null });
    expect(pushRowState("disabled", false)).toEqual({ action: "enable", busy: false, disabled: false, on: false, sub: null });
    expect(pushRowState("loading", false)).toEqual({ action: "none", busy: true, disabled: true, on: false, sub: null });
    expect(pushRowState("denied", false)).toEqual({ action: "openSettings", busy: false, disabled: false, on: false, sub: COPY.pushBlocked });
    expect(pushRowState("denied", true)).toEqual({ action: "enable", busy: false, disabled: false, on: false, sub: COPY.pushBlocked });
    expect(pushRowState("unsupported", false)).toEqual({ action: "enable", busy: false, disabled: false, on: false, sub: COPY.pushUnsupported });
    expect(pushRowState("retry", false)).toEqual({ action: "enable", busy: false, disabled: false, on: false, sub: COPY.pushRetry });
    expect(pushRowState("disabled-build", false)).toEqual({ action: "none", busy: false, disabled: true, on: false, sub: COPY.pushNotInBuild });
  });

  it("email alerts > given the server's answer > tappable only once read and available; unverified says so", () => {
    const available = { available: true, comingSoon: false, enabled: true };
    const unverified = { available: false, comingSoon: false, enabled: false };
    expect(emailRowState(available, true, false)).toEqual({ disabled: false, on: true, sub: null });
    expect(emailRowState(available, false, false)).toEqual({ disabled: true, on: true, sub: null });
    expect(emailRowState(available, true, true)).toEqual({ disabled: true, on: true, sub: null });
    expect(emailRowState(unverified, true, false)).toEqual({ disabled: true, on: false, sub: COPY.emailVerify });
  });

  it("line > given the API's LINE state > Coming soon until a sender exists, then a switch that needs a linked account", () => {
    const soon = { available: false, comingSoon: true, enabled: false };
    const linked = { available: true, comingSoon: false, enabled: true };
    const unlinked = { available: false, comingSoon: false, enabled: false };
    expect(lineRowState(soon, true, false)).toBeNull();
    expect(lineRowState(linked, false, false)).toBeNull();
    expect(lineRowState(linked, true, false)).toEqual({ disabled: false, on: true, sub: null });
    expect(lineRowState(linked, true, true)).toEqual({ disabled: true, on: true, sub: null });
    expect(lineRowState(unlinked, true, false)).toEqual({ disabled: true, on: false, sub: COPY.lineLink });
  });

  it("promotions > given the member's consent > off unless stored on, and still until the server answers", () => {
    const off = { available: true, comingSoon: false, enabled: false };
    const on = { available: true, comingSoon: false, enabled: true };
    expect(promosRowState(off, true, false)).toEqual({ disabled: false, on: false, sub: COPY.promosSub });
    expect(promosRowState(on, true, false)).toEqual({ disabled: false, on: true, sub: COPY.promosSub });
    expect(promosRowState(off, false, false).disabled).toBe(true);
    expect(promosRowState(off, true, true).disabled).toBe(true);
  });

  it("device permissions > given a tap > not asked yet asks (notifications through the push opt-in), set ones open settings, unusable ones do nothing", () => {
    const run = () => ({ ask: vi.fn(), askPush: vi.fn(), openSettings: vi.fn() });
    const [push, media, tracking] = buildOsGrantChecklistRows({ platformOS: "ios", media: "undetermined", notifications: "undetermined", tracking: "undetermined" });
    const asked = run();
    for (const row of [push, media, tracking]) pressGrantRow(row, asked);
    expect(asked.askPush).toHaveBeenCalledTimes(1);
    expect(asked.ask.mock.calls).toEqual([["media"], ["tracking"]]);
    expect(asked.openSettings).not.toHaveBeenCalled();

    const [allowed] = buildOsGrantChecklistRows({ platformOS: "ios", media: "granted" });
    const opened = run();
    pressGrantRow(allowed, opened);
    expect(opened.openSettings).toHaveBeenCalledWith(allowed);
    expect(opened.ask).not.toHaveBeenCalled();

    const [unusable] = buildOsGrantChecklistRows({ platformOS: "ios", notifications: "unavailable" });
    const still = run();
    pressGrantRow(unusable, still);
    expect([still.ask, still.askPush, still.openSettings].every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });
});
