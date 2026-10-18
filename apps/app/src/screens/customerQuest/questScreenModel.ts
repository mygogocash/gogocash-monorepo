import type { QuestWindow } from "@mobile/quest/questRankResource";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";

// Desktop quest: equal-width columns (sub+tasks | tips+leaderboard) with a 96px gap.
export const QUEST_DESKTOP_PRIMARY_FLEX = 1;
export const QUEST_DESKTOP_RAIL_FLEX = 1;
export const QUEST_DESKTOP_COLUMN_GAP = 96;

/**
 * Tint for the selected tab's label AND its icon. One function so the two cannot
 * drift — the icon takes it as a prop, the label through `tabTextActive`.
 *
 * Per-theme because primaryDark measures only 2.94:1 on the light card, under the
 * 4.5:1 that 12px text needs; accent takes light mode to 7.8:1 and dark was already
 * at 9.2:1.
 */
export function questActiveTabTint(colors: ThemeColors): string {
  return pickThemed(colors, colors.accent, colors.primaryDark);
}

export function sameQuestWindow(
  left: QuestWindow | null,
  right: QuestWindow | null,
): boolean {
  return Boolean(
    left &&
    right &&
    left.startPath === right.startPath &&
    left.endPath === right.endPath,
  );
}

// What the "View" dialog shows: the already-rendered row values plus its rank.
export type QuestHistoryPlayerSummary = {
  name: string;
  points: string;
  rank: number;
};

// Privacy-shortened username (web parity: <=11 chars -> first3...last3, else first6...last6).
export function truncateQuestName(username: string): string {
  const name = username.trim();
  return name.length <= 11
    ? `${name.slice(0, 3)}...${name.slice(-3)}`
    : `${name.slice(0, 6)}...${name.slice(-6)}`;
}

// Static-mock interpolation for the web's ICU {placeholder} copy (this build has no live quest data).
export function fillTemplate(
  template: string,
  vars: Record<string, string>,
): string {
  return Object.entries(vars).reduce(
    (acc, [key, value]) => acc.split(`{${key}}`).join(value),
    template,
  );
}
