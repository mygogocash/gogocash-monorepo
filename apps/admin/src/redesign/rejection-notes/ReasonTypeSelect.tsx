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
 * in the team's words. The column header names it on screen, so its label
 * (which names the note) is for screen readers only.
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
      label={label}
      hideLabel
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
