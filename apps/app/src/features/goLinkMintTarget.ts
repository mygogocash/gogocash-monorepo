import { safeHttpUrl } from "@mobile/api/safeHttpUrl";

/**
 * Redirect-only Shopee hosts whose path is an opaque share token, not durable
 * product identity. A false positive here only asks the preview endpoint to
 * resolve once more; a false negative can send a member to the marketplace
 * home page, so this gate is intentionally conservative across Shopee regions.
 */
export function goLinkTargetRequiresResolution(value: string): boolean {
  const safe = safeHttpUrl(value);
  if (!safe) return false;

  const host = new URL(safe).hostname.toLowerCase();
  return (
    host === "shp.ee" ||
    host.endsWith(".shp.ee") ||
    host.startsWith("s.shopee.")
  );
}

/**
 * The destination the affiliate provider mints against — the single input that
 * decides where a GoGoLink member actually lands.
 *
 * #1410: pasting a Shopee SHORT link (`s.shopee.co.th/3LPkLZg1iP`) sent the
 * member to the Shopee homepage. That host carries no product identity in its
 * path, and it was what the mint was asked to target. #1572 fixed it by riding
 * the redirect walk's destination back on the preview as `resolvedUrl` — the
 * walk already ran when the sheet opened, so the product URL existed and was
 * being thrown away.
 *
 * Extracted from `useGoLinkResolution` so the decision is testable on its own.
 * It had no direct coverage, and this ticket has already regressed once: #1447
 * listed it under `Closes`, auto-closed it on merge, and the short-link path
 * stayed broken. The preview client's tests cover transporting `resolvedUrl`;
 * nothing pinned that the mint prefers it.
 *
 * `resolvedUrl` crosses the wire as JSON, so it is re-checked here rather than
 * taken on faith. This pure decision still falls back to the pasted link; the
 * click boundary must reject that fallback when
 * `goLinkTargetRequiresResolution(...)` says it is only a redirect token.
 */
export function resolveGoLinkMintTarget(
  pastedUrl: string,
  resolvedUrl?: string | null,
): string {
  return safeHttpUrl(resolvedUrl ?? "") ?? pastedUrl;
}
