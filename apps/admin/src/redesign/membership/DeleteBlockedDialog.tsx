"use client";

import Button from "../ui/Button";
import Notice from "../ui/Notice";
import PopUp from "./PopUp";

// Off also refuses a store renewal (customer-entitlement.service.ts): the
// store charges the member, and the membership is not extended.
const TURN_OFF_RULE =
  "Turn the tier Off instead: nobody new can buy it, and members already on it keep it until their period ends. While it is Off, store renewals are not applied. Delete opens once no member is on it.";

type Props = {
  tierName: string;
  /** The API's 409 words, as they came. */
  reason: string;
  /** False for a tier that is already Off: Close is the only way out. */
  canTurnOff: boolean;
  busy: boolean;
  /** The turn-off's refusal, as it came. */
  error: string | null;
  onTurnOff: () => void;
  onClose: () => void;
};

/**
 * Board 1D, Delete blocked: the API refuses to delete a tier while members
 * are on it (#4367). The pop-up shows the API's words and offers Turn tier
 * off instead.
 */
export default function DeleteBlockedDialog({
  tierName,
  reason,
  canTurnOff,
  busy,
  error,
  onTurnOff,
  onClose,
}: Props) {
  return (
    <PopUp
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
          {canTurnOff ? (
            <Button disabled={busy} onClick={onTurnOff}>
              Turn tier off
            </Button>
          ) : null}
        </>
      }
    >
      <Notice tone="rule">{TURN_OFF_RULE}</Notice>
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger-strong m-0">
          {error}
        </p>
      ) : null}
    </PopUp>
  );
}
