/*
 * Share option A (owner picked A for every share outside GoGoQuest,
 * 2026-10-18): the links each channel of the branded share sheet opens.
 * Pure rules; the sheet itself is GuideShareSheet.
 */

/** A channel of the sheet; also the name the server records the send under (/user/referral-share). */
export type GuideShareChannel = "line" | "messenger" | "facebook" | "copy" | "more";

/** The words, then the link once on its own line (a link inside the words would show twice in some apps). */
export function guideShareText(message: string, url: string | null): string {
  return url ? `${message}\n${url}` : message;
}

/** LINE's own share page: it carries the words and the link, and opens LINE's chat picker. */
export function lineShareUrl(text: string): string {
  return `https://line.me/R/share?text=${encodeURIComponent(text)}`;
}

/** Messenger's app link. It takes a link only; our words cannot ride along. */
export function messengerShareUrl(url: string): string {
  return `fb-messenger://share?link=${encodeURIComponent(url)}`;
}

/** Facebook's share page. Facebook takes a link only and draws its own preview. */
export function facebookShareUrl(url: string): string {
  return `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`;
}

/**
 * The buttons, LINE first: Thailand's chat app. Messenger and Facebook share a
 * link, so they need one; Messenger's app link only opens on a phone.
 */
export function guideShareChannels({ hasUrl, platformOs }: { hasUrl: boolean; platformOs: string }): GuideShareChannel[] {
  if (!hasUrl) return ["line", "copy", "more"];
  return platformOs === "web" ? ["line", "facebook", "copy", "more"] : ["line", "messenger", "facebook", "copy", "more"];
}

/** The attribution part of an invite link: `ref=<code>`, or the legacy `referral_id=<id>`. */
const INVITE_PARAM = /[?&](ref|referral_id)=([^&#]+)/i;

/**
 * A shop's page carrying the member's invite: the friend lands on that shop,
 * and the invite is kept for sign-up (pendingReferral reads `ref` and
 * `referral_id` on any path). The parameter is lifted from the member's own
 * invite link, so the shop link credits exactly who the invite link credits;
 * the demo link (fixtures) and no link at all give the plain shop page.
 */
export function shopShareLink({ base, inviteUrl, shopId }: { base: string; inviteUrl: string; shopId: string }): string {
  const page = `${base.replace(/\/+$/, "")}/shop/${encodeURIComponent(shopId)}`;
  const invite = INVITE_PARAM.exec(inviteUrl);
  return invite ? `${page}?${invite[1]}=${invite[2]}` : page;
}
