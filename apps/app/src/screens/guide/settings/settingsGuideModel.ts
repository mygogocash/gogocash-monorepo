import type { NotificationChannelState } from "@gogocash/contracts";

import type { NotificationPushStatus } from "@mobile/account/useNotificationSettings";
import { osGrantRowAction, type OsGrantRow } from "@mobile/consent/osGrantChecklist";
import { webAccountSettingsPage, webDesktopFooter, webLocaleRegionPanel } from "@mobile/design/webDesignParity";

import { SETTINGS_GUIDE_COPY as COPY } from "./settingsGuideCopy";

/**
 * The language sheet (SetA3): only Thai and English (owner, 2026-10-17), each
 * in its own words over its name in the other language. Not translated.
 */
export const GUIDE_LANGUAGES = [
  { code: "th", label: "ไทย", sub: "Thai" },
  { code: "en", label: "English", sub: "อังกฤษ" },
] as const;

export type GuideLanguageCode = (typeof GUIDE_LANGUAGES)[number]["code"];

/** The language row's value: the language's own name. A member who chose Vietnamese still sees it. */
export function languageValue(locale: string): string {
  return webLocaleRegionPanel.languages.find((language) => language.code === locale)?.label ?? locale;
}

/** The scheduled-deletion card's date, short as drawn ("16 พ.ย. 2569"); an unreadable value shows as it came. */
export function deletionDateWords(iso: string, locale: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const dateLocale = locale === "th" ? "th-TH" : locale === "vi" ? "vi-VN" : "en-GB";
  return parsed.toLocaleDateString(dateLocale, { day: "numeric", month: "short", year: "numeric" });
}

export type CommunityId = (typeof webAccountSettingsPage.community.cards)[number]["id"];

export type CommunityItem = { id: CommunityId; label: string; href: string | null };

/**
 * Today's 13 community channels in today's order. Seven have a real address in
 * the shared footer links; the other six open nothing until the owner gives one.
 */
export function communityItems(): CommunityItem[] {
  const hrefs = new Map<string, string>(webDesktopFooter.socialLinks.map((link) => [link.label.toLowerCase(), link.href]));
  return webAccountSettingsPage.community.cards.map((card) => ({ id: card.id, label: card.label, href: hrefs.get(card.id) ?? null }));
}

export type PushRowState = {
  action: "enable" | "disable" | "openSettings" | "none";
  busy: boolean;
  disabled: boolean;
  on: boolean;
  sub: string | null;
};

/**
 * แจ้งเตือนบนมือถือ: the switch is on only when push is on. Blocked by the
 * phone, a tap opens its settings (the web cannot, so it asks again, as today).
 */
export function pushRowState(status: NotificationPushStatus, isWeb: boolean): PushRowState {
  const off = { busy: false, disabled: false, on: false };
  switch (status) {
    case "enabled":
      return { ...off, action: "disable", on: true, sub: null };
    case "disabled":
      return { ...off, action: "enable", sub: null };
    case "loading":
      return { action: "none", busy: true, disabled: true, on: false, sub: null };
    case "denied":
      return { ...off, action: isWeb ? "enable" : "openSettings", sub: COPY.pushBlocked };
    case "unsupported":
      return { ...off, action: "enable", sub: COPY.pushUnsupported };
    case "retry":
      return { ...off, action: "enable", sub: COPY.pushRetry };
    case "disabled-build":
      return { ...off, action: "none", disabled: true, sub: COPY.pushNotInBuild };
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

/** แจ้งเตือนผ่านอีเมล: tappable only once the server answered and the email can receive; unverified says why. */
export function emailRowState(
  email: NotificationChannelState,
  loaded: boolean,
  pending: boolean,
): { disabled: boolean; on: boolean; sub: string | null } {
  return {
    disabled: !loaded || !email.available || pending,
    on: email.enabled,
    sub: loaded && !email.available && !email.comingSoon ? COPY.emailVerify : null,
  };
}

export type ChannelRowState = { disabled: boolean; on: boolean; sub: string | null };

/**
 * แจ้งเตือนผ่าน LINE: "Coming soon" (null) until the API reports a sender.
 * Then a switch, tappable once the member's LINE account is linked; until
 * then it says how to link it.
 */
export function lineRowState(line: NotificationChannelState, loaded: boolean, pending: boolean): ChannelRowState | null {
  if (!loaded || line.comingSoon) return null;
  return {
    disabled: !line.available || pending,
    on: line.enabled,
    sub: line.available ? null : COPY.lineLink,
  };
}

/** โปรโมชันและข่าวสาร: the member's consent to deals and news, off until they turn it on. */
export function promosRowState(promos: NotificationChannelState, loaded: boolean, pending: boolean): ChannelRowState {
  return {
    disabled: !loaded || !promos.available || pending,
    on: promos.enabled,
    sub: COPY.promosSub,
  };
}

export type GrantRowHandlers = {
  /** Ask the phone for camera & photos or app tracking. */
  ask(id: "media" | "tracking"): void;
  /** Notifications are asked through the push opt-in (its primer first). */
  askPush(): void;
  openSettings(row: OsGrantRow): void;
};

/**
 * Device permissions (owner, 2026-10-18: "should be workable"): a tap on a
 * row not asked yet asks the phone, and on an allowed or turned-off row opens
 * the phone's settings. Rows the build cannot use do nothing.
 */
export function pressGrantRow(row: OsGrantRow, run: GrantRowHandlers): void {
  const action = osGrantRowAction(row);
  if (action === "openSettings") {
    run.openSettings(row);
    return;
  }
  if (action !== "ask") return;
  if (row.id === "notifications") run.askPush();
  else if (row.id === "media" || row.id === "tracking") run.ask(row.id);
}
