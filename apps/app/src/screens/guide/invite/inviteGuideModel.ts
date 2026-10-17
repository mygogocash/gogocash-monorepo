import { toQR } from "toqr";

import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import {
  pickReferralOverrideLocale,
  type ReferralCopyOverridePayload,
} from "@mobile/referral/referralRewardOverrides";

/** The friends tab's chips, in today's order: everyone, joined only, shopping. */
export type InviteFriendChip = "all" | "account" | "shop";

export const INVITE_FRIEND_CHIPS: ReadonlyArray<{ id: InviteFriendChip; label: string }> = [
  { id: "all", label: "All Invitations" },
  { id: "account", label: "Created Account" },
  { id: "shop", label: "Shopped with Us" },
];

/**
 * The admin's own line for the reward (admin Referral programme page, "lead"),
 * already in the reader's language — or null, which keeps the drawn words.
 * Same language rule as today's page: Thai readers get Thai, everyone else
 * English (owner, 2026-09-10).
 */
export function inviteAdminLine(
  payload: ReferralCopyOverridePayload | null | undefined,
  locale: string | null | undefined,
): string | null {
  const line = payload?.[pickReferralOverrideLocale(locale)]?.lead;
  const text = typeof line === "string" ? line.trim() : "";
  return text || null;
}

export function inviteFriendRows(
  rows: readonly ReferralInviteRow[],
  chip: InviteFriendChip,
): readonly ReferralInviteRow[] {
  return chip === "all" ? rows : rows.filter((row) => row.category === chip);
}

export type InviteQr = { readonly size: number; dark(x: number, y: number): boolean };

/*
 * Level Q (toqr's enum value 3): the gift sits over the middle of the code,
 * and Q still reads with a quarter of it covered.
 */
const QR_LEVEL_Q = 3 as Parameters<typeof toQR>[1];

export function inviteQrModules(text: string): InviteQr {
  const modules = toQR(text, QR_LEVEL_Q);
  const size = Math.round(Math.sqrt(modules.length));
  return { dark: (x, y) => (modules[y * size + x] & 1) === 1, size };
}

/*
 * Each square overlaps its neighbours by a hair: at 184 points a module is not
 * a whole number of pixels, and exact squares leave faint seams between them.
 */
const QR_SQUARE = 1.04;

/** One square per dark module, in module units, for a `viewBox="0 0 size size"`. */
export function inviteQrPath(qr: InviteQr): string {
  const squares: string[] = [];
  for (let y = 0; y < qr.size; y += 1) {
    for (let x = 0; x < qr.size; x += 1) {
      if (qr.dark(x, y)) squares.push(`M${x} ${y}h${QR_SQUARE}v${QR_SQUARE}h-${QR_SQUARE}z`);
    }
  }
  return squares.join("");
}

/**
 * Saving the QR picture works on the web today. Phones need two parts that
 * only arrive with a new app build, so the button turns up there once they do
 * (owner, 2026-10-14).
 */
export function canSaveInviteQr(os: string): boolean {
  return os === "web";
}

type QrCanvas = { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void };

/** Paints the code for the saved picture, white all round; returns the picture's side. */
export function drawInviteQr(ctx: QrCanvas, qr: InviteQr, { margin, scale }: { margin: number; scale: number }): number {
  const side = (qr.size + margin * 2) * scale;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, side, side);
  ctx.fillStyle = "#1F2421";
  for (let y = 0; y < qr.size; y += 1) {
    for (let x = 0; x < qr.size; x += 1) {
      if (qr.dark(x, y)) ctx.fillRect((x + margin) * scale, (y + margin) * scale, scale, scale);
    }
  }
  return side;
}

export type InviteShareOutcome = "shared" | "dismissed" | "copied" | "failed";

/**
 * "แชร์ไปที่": the phone's own share menu with the link. A browser without one
 * (most desktops) copies the link instead, so the button always does something.
 */
export async function shareInviteLink({
  copy,
  share,
  url,
}: {
  copy(text: string): Promise<boolean>;
  share(content: { message: string }): Promise<{ action: string }>;
  url: string;
}): Promise<InviteShareOutcome> {
  try {
    // The link as the message only: passing it as `url` too shows it twice in some apps.
    const result = await share({ message: url });
    return result.action === "dismissedAction" ? "dismissed" : "shared";
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return "dismissed";
    return (await copy(url)) ? "copied" : "failed";
  }
}
