import type { Mintability, MintabilityReason } from "@/types/api";

/**
 * The only place mintability copy lives. `apps/admin` has no i18n dependency and
 * no `useTranslations`, so these are inline literals like every other admin
 * string; the localisation suites cover `apps/app`, not this workspace.
 *
 * Each label names the remedy rather than only the symptom. A generic "cannot
 * mint" would reproduce the conflation that made this class of breakage take a
 * full session to diagnose — the operator needs to know whether to approve a
 * row, enable it, or attach a partner campaign.
 *
 * Keyed by `Exclude<MintabilityReason, "ok">`, so adding a reason to the union
 * without adding copy here is a compile error rather than a blank badge.
 */
const COPY: Record<
  Exclude<MintabilityReason, "ok">,
  { label: string; detail: string }
> = {
  no_provider_for_source: {
    label: "Cannot mint — manual integration",
    detail:
      "Created from a pasted tracking URL, so it belongs to no partner network. Click-outs will always fail. Fix: attach a partner campaign.",
  },
  disabled: {
    label: "Cannot mint — disabled",
    detail: "This offer is disabled. Enable it to serve click-outs.",
  },
  pending_review: {
    label: "Cannot mint — pending review",
    detail: "Awaiting curation approval before it can serve click-outs.",
  },
  rejected: {
    label: "Cannot mint — rejected",
    detail: "Rejected during curation and will not serve click-outs.",
  },
  partner_unavailable: {
    label: "Cannot mint — partner unavailable",
    detail:
      "Hidden. An Involve programme hidden for a saved reason may come back after a catalogue sync once its link opens the shop and it passes the go-live checks; otherwise an admin must un-hide it.",
  },
};

/**
 * Renders nothing when the offer can mint, or when the field is absent — the API
 * omits it if its supplementary liveness query fails, and a missing badge is the
 * intended degradation.
 *
 * `can_mint` wins over `reason`. The boolean is authoritative (the API derives it
 * from the same query the mint uses) while `reason` is advisory, so a
 * contradictory payload must not produce a warning on a brand that mints fine.
 */
export default function MintabilityBadge({
  mintability,
}: {
  mintability?: Mintability;
}) {
  if (!mintability) return null;
  /*
   * #1835 — checked BEFORE the can_mint gate, because this offer mints fine. It
   * has no reviewed `merchant_domains`, so the mint authorizes product URLs
   * against the partner-supplied preview link alone: a member whose link is on a
   * sibling regional host (shopee.co.th against a preview naming shopee.co.id)
   * gets a Shop Now button that never works, while the row looks configured.
   *
   * Shown only when the offer is otherwise mintable, so a disabled or rejected
   * row still leads with the reason it serves nothing at all.
   */
  if (mintability.can_mint) {
    if (mintability.product_authority !== "preview_url_fallback") return null;
    return (
      <span
        title="Product links are authorized against this offer's preview_url alone, so a member's link on any other host of the same merchant is rejected. Fix: add the merchant's reviewed hostnames to Merchant domains."
        className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium whitespace-nowrap text-amber-800 ring-1 ring-amber-200 ring-inset dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30"
      >
        <span aria-hidden="true">⚠</span>
        Needs merchant domains
      </span>
    );
  }
  if (mintability.reason === "ok") return null;
  const copy = COPY[mintability.reason];
  if (!copy) return null;
  return (
    <span
      title={copy.detail}
      className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium whitespace-nowrap text-amber-800 ring-1 ring-amber-200 ring-inset dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30"
    >
      <span aria-hidden="true">⚠</span>
      {copy.label}
    </span>
  );
}
