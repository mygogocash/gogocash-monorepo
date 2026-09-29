import { useMemo } from "react";
import { FormSectionJumpNav } from "@/components/form/FormSectionJumpNav";

export function OfferFormSectionNav({
  showReference,
  showMedia,
}: {
  showReference: boolean;
  showMedia: boolean;
}) {
  const links = useMemo(
    () =>
      [
        ...(showReference
          ? [{ id: "offer-section-reference", label: "Reference" }]
          : []),
        { id: "offer-section-brand", label: "Brand & Cashback" },
        { id: "offer-section-merch", label: "Promotion" },
        { id: "offer-section-upsize", label: "Upsize event" },
        ...(showMedia
          ? [{ id: "offer-section-media", label: "Logo & Medias" }]
          : []),
        { id: "offer-section-tracking", label: "Partner & Tracking link" },
        {
          id: "offer-section-tracking-period",
          label: "Cashback tracking period",
        },
        { id: "offer-section-policy", label: "Terms & Conditions" },
      ] as const,
    [showReference, showMedia],
  );
  return (
    <FormSectionJumpNav links={[...links]} ariaLabel="Jump to form section" />
  );
}
