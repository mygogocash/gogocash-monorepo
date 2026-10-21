"use client";

import Label from "@/components/form/Label";
import Input from "@/components/form/input/InputField";
import { ControlButton } from "@/components/ui/control/Control";
import { Modal } from "@/components/ui/modal";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";

type ImportInvolveBrandDialogProps = {
  isOpen: boolean;
  onClose: () => void;
};

/**
 * #2885 — bring one brand Involve has approved into admin, without waiting for
 * the monthly sync or running the catalogue-wide "Sync brand list".
 *
 * The API inserts a review draft (hidden from customers) or reports the brand
 * admin already has. Success is only confirmed from the API's answer; the admin
 * is then taken to the brand to name it, review it and switch it on.
 */
export default function ImportInvolveBrandDialog({
  isOpen,
  onClose,
}: ImportInvolveBrandDialogProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [offerIdText, setOfferIdText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const importOffer = useMutation({
    mutationFn: (offerId: number) => apiClient.importInvolveOffer(offerId),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
      const label = result.offer.name
        ? `“${result.offer.name}”`
        : `Involve offer ${result.offer.offer_id}`;
      toast.success(
        result.outcome === "imported"
          ? `${label} is now in admin as a draft. Name it, answer “Partner allows cashback”, review it and switch it on to make it shoppable.`
          : `${label} is already in admin. Opening it.`,
      );
      setOfferIdText("");
      setError(null);
      onClose();
      router.push(`/brands/${encodeURIComponent(result.offer._id)}`);
    },
    onError: (err) => {
      setError(
        getApiErrorMessage(
          err,
          "Could not import this brand. Nothing was saved. Please try again.",
        ),
      );
    },
  });

  const close = () => {
    if (importOffer.isPending) return;
    setError(null);
    onClose();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={close}
      labelledBy="import-involve-brand-title"
      showCloseButton={false}
      className="max-w-md p-6"
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (importOffer.isPending) return;
          const trimmed = offerIdText.trim();
          if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) {
            setError(
              "Enter the Involve offer ID as digits only, for example 5116.",
            );
            return;
          }
          setError(null);
          importOffer.mutate(Number(trimmed));
        }}
      >
        <h3
          id="import-involve-brand-title"
          className="text-head-md font-semibold text-gray-900 dark:text-white"
        >
          Import a brand from Involve
        </h3>
        <p className="text-head-sm mt-2 mb-4 text-gray-600 dark:text-gray-400">
          For a brand Involve has approved that is not in admin yet. It arrives
          as a draft that customers cannot see until you name it, answer
          “Partner allows cashback”, review it and switch it on. Rates come from
          Involve; no other brand is changed.
        </p>
        <Label htmlFor="import-involve-offer-id">Involve offer ID</Label>
        <Input
          id="import-involve-offer-id"
          inputMode="numeric"
          autoComplete="off"
          placeholder="e.g. 5116"
          value={offerIdText}
          onChange={(e) => setOfferIdText(e.target.value)}
          disabled={importOffer.isPending}
          error={Boolean(error)}
        />
        {error ? (
          <p
            role="alert"
            className="text-head-sm mt-3 text-red-600 dark:text-red-500"
          >
            {error}
          </p>
        ) : null}
        <div className="mt-6 flex justify-end gap-3">
          <ControlButton
            role="secondary"
            disabled={importOffer.isPending}
            onClick={close}
          >
            Cancel
          </ControlButton>
          <ControlButton
            role="primary"
            type="submit"
            disabled={importOffer.isPending || !offerIdText.trim()}
          >
            {importOffer.isPending ? "Importing…" : "Import brand"}
          </ControlButton>
        </div>
      </form>
    </Modal>
  );
}
