"use client";

import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import Notice from "../ui/Notice";

// Off also refuses a store renewal (customer-entitlement.service.ts): the
// store charges the member, and the membership is not extended.
const TURN_OFF_RULE =
  "Turn the tier Off instead: nobody new can buy it, and members already on it keep it until their period ends. While it is Off, store renewals are not applied. Delete opens once no member is on it.";

// #4367 OD1: the server keeps the tier RevenueCat maps
// (REVENUECAT_GOGOPASS_TIER_ID) whatever its members. Off is no way out: an
// Off tier makes the purchase and renewal sync answer 503 too. Moving
// GoGoPass to another tier is not a variable edit: it needs an owner decision
// and a migration of every RevenueCat membership row in the same cut
// (knowledge/delivery/gogopass-entitlement-identifiers.md).
const REVENUECAT_RULE =
  "Delete opens only after an engineer sets GoGoPass to another tier on the server. Turning this tier Off is no way around it: nobody new can buy GoGoPass, and store renewals are not applied.";

/** Why the API refused: members on the tier, or RevenueCat maps it (OD1). */
export type DeleteBlockedKind = "members" | "revenuecat";

type Props = {
  tierName: string;
  /** The API's 409 words, as they came. */
  reason: string;
  kind: DeleteBlockedKind;
  /**
   * False for a tier that is already Off: Close is the only way out. Even
   * when true, Turn tier off is never offered for the tier RevenueCat maps.
   */
  canTurnOff: boolean;
  busy: boolean;
  /** The turn-off's refusal, as it came. */
  error: string | null;
  onTurnOff: () => void;
  onClose: () => void;
};

/**
 * Board 1D, Delete blocked: the API refuses to delete a tier while members
 * are on it (#4367), and the tier RevenueCat maps even with no member on it
 * (OD1). The pop-up shows the API's words and what to do: Turn tier off
 * instead while members are on it, or a server change for the RevenueCat tier.
 * Drawn in the kit Dialog, 520px wide, described by the API's words (#5210).
 */
export default function DeleteBlockedDialog({
  tierName,
  reason,
  kind,
  canTurnOff,
  busy,
  error,
  onTurnOff,
  onClose,
}: Props) {
  const offerTurnOff = canTurnOff && kind === "members";
  return (
    <Dialog
      title={`${tierName} cannot be deleted`}
      subtitle={reason}
      width={520}
      busy={busy}
      closeLabel="Close this message"
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Close
          </Button>
          {offerTurnOff ? (
            <Button disabled={busy} onClick={onTurnOff}>
              Turn tier off
            </Button>
          ) : null}
        </>
      }
    >
      <Notice tone="rule">
        {kind === "revenuecat" ? REVENUECAT_RULE : TURN_OFF_RULE}
      </Notice>
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger-strong m-0">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
