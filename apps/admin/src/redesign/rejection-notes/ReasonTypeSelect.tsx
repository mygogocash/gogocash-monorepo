"use client";

import {
  isConversionRejectionReasonType,
  type ConversionRejectionReasonType,
} from "@gogocash/contracts";

import { REJECTION_REASON_TYPE_OPTIONS } from "@/lib/api/rejectionReasonsApi";

import FormField from "../ui/FormField";

const OPTIONS = [
  { value: "", label: "Choose a type", disabled: true },
  ...REJECTION_REASON_TYPE_OPTIONS,
];

/**
 * The reason type box in a list row: the kit's 36px select with the six types
 * in the team's words. From 768px the column header names it on screen, so
 * its "Reason type" label is for screen readers only. Below 768px the row is
 * a stacked card whose action group draws no column header, so the label
 * shows above the box (#5707), and the card's action group lifts it to 44px.
 * Either way its accessible name is `label`, which names the note.
 */
export default function ReasonTypeSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ConversionRejectionReasonType | "";
  onChange: (type: ConversionRejectionReasonType) => void;
}) {
  return (
    <FormField
      as="select"
      label="Reason type"
      hideLabel="from-md"
      aria-label={label}
      className="flex-1"
      value={value}
      options={OPTIONS}
      onChange={(event) => {
        const next = event.target.value;
        if (isConversionRejectionReasonType(next)) onChange(next);
      }}
    />
  );
}
