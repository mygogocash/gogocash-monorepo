"use client";

import { ControlButton } from "@/components/ui/control/Control";
import { Modal } from "@/components/ui/modal";

/** The API's code for a delete refused because the brand has history (#3112). */
export const OFFER_DELETE_BLOCKED = "OFFER_DELETE_BLOCKED";

/** A delete the API refused: which brand, the API's reason, and its state. */
export type BlockedOfferDelete = {
  name: string;
  message: string;
  alreadyOff: boolean;
};

const BODY_CLASS = "text-head-md-desc mt-2 text-gray-600 dark:text-gray-400";

/**
 * Shown when the API refuses to delete a brand line because it has orders,
 * Shop now taps or missing-order claims (#3112). The API's reason is shown as
 * is. The way forward is switching it Off, which happens in its editor (the
 * Live switch), so a Super Admin gets a button that opens it.
 */
export default function OfferDeleteBlockedDialog({
  blocked,
  canSwitchOff,
  onSwitchOff,
  onClose,
}: {
  blocked: BlockedOfferDelete | null;
  /** Super Admin: may open the editor that holds the Live switch. */
  canSwitchOff: boolean;
  onSwitchOff: () => void;
  onClose: () => void;
}) {
  const offerSwitchOff =
    blocked !== null && canSwitchOff && !blocked.alreadyOff;
  return (
    <Modal
      isOpen={blocked !== null}
      onClose={onClose}
      showCloseButton={false}
      className="max-w-md p-6"
      labelledBy="offer-delete-blocked-title"
    >
      {blocked ? (
        <div>
          <h3
            id="offer-delete-blocked-title"
            className="text-head-md text-gray-900 dark:text-white"
          >
            “{blocked.name}” can’t be deleted
          </h3>
          <p role="alert" className={BODY_CLASS}>
            {blocked.message}
          </p>
          {blocked.alreadyOff ? (
            <p className={BODY_CLASS}>
              It is already switched off, so members don’t see it. Nothing else
              is needed.
            </p>
          ) : !canSwitchOff ? (
            <p className={BODY_CLASS}>Ask a Super Admin to switch it off.</p>
          ) : null}
          <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <ControlButton role="secondary" onClick={onClose}>
              Close
            </ControlButton>
            {offerSwitchOff ? (
              <ControlButton role="primary" onClick={onSwitchOff}>
                Open to switch off
              </ControlButton>
            ) : null}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
