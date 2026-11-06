"use client";

import { useQuery } from "@tanstack/react-query";

import { fetcher } from "@/lib/axios/client";
import { feeFallbackText, FEE_STRUCTURE_LOADING } from "@/lib/commissionFee";
import type { MaxCapCurrency } from "@/lib/offerMaxCap";
import type { ResCategoryList } from "@/types/category";

import { memberNet, parseRate } from "../brands/programPage/fields";
import { SectionHead } from "../brands/parts";
import FormField from "../ui/FormField";
import {
  RATE_RULE,
  switchFeeMode,
  type ProgramDraft,
} from "./createBrandModel";

const FRAME =
  "rounded-ggc-xl border-ggc-accent flex flex-col gap-4 border px-4 py-4";

function percent(value: number): string {
  return `${value}%`;
}

/**
 * The program sections on edit mode (owner, 23 Oct 2026: as the program page
 * on 3B), filled from the partner: Cashback, Tracking period, Terms and
 * Program rules. No per-section Save, no upsize and no note to members
 * while creating: the page saves them all at once after the join, with one
 * `PATCH /admin/update-offer/:id` (`programPatchBody`).
 */
export default function ProgramSections({
  draft,
  onChange,
  number,
  feePercent,
  feeIsFallback,
  feePending,
  capCurrency,
  partnerRate,
  partnerDays,
}: {
  draft: ProgramDraft;
  onChange: (next: ProgramDraft) => void;
  /** The first section's number on the page ("4 · Cashback"). */
  number: number;
  feePercent: number;
  feeIsFallback: boolean;
  feePending: boolean;
  capCurrency: MaxCapCurrency;
  /** The partner's rate as it gave it; "" when none. */
  partnerRate: string;
  partnerDays: { tracking: number | null; confirm: number | null };
}) {
  const set = (patch: Partial<ProgramDraft>) =>
    onChange({ ...draft, ...patch });
  const categories = useQuery<ResCategoryList[]>({
    queryKey: ["getCategory", "form-offer-policy"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 60_000,
  });
  const templates = (Array.isArray(categories.data) ? categories.data : [])
    .map((row) => ({ id: row._id, name: row.name?.trim() ?? "" }))
    .filter((row) => row.name);

  const preview =
    draft.rateText.trim() && !feePending
      ? memberNet(draft.feeMode, draft.rateText, feePercent)
      : null;
  const rateBad =
    Boolean(draft.rateText.trim()) && parseRate(draft.rateText) == null;
  const autoLabel = feePending
    ? `Auto · ${FEE_STRUCTURE_LOADING}`
    : `Auto · ${feePercent}%`;
  const two = draft.flow === "two_step";
  const days = (n: number | null) =>
    n == null ? "The partner gave none." : `The partner's: ${n} days.`;

  return (
    <>
      <section
        aria-labelledby="create-cashback"
        className="flex flex-col gap-3"
      >
        <SectionHead
          id="create-cashback"
          title={`${number} · Cashback`}
          description="What members earn from this program on normal days."
        />
        <div className={FRAME}>
          <FormField
            label="GoGoCash fee"
            as="select"
            value={draft.feeMode}
            // Round 2 L-d: as the program page, no switch while Fee
            // structure loads, so it never converts with the fallback fee.
            disabled={feePending}
            options={[
              { value: "auto", label: autoLabel },
              { value: "manual", label: "Manual" },
            ]}
            onChange={(event) =>
              onChange(
                switchFeeMode(
                  draft,
                  event.target.value === "manual" ? "manual" : "auto",
                  feePercent,
                ),
              )
            }
            help={
              draft.feeMode === "manual"
                ? "Members get exactly the number you type."
                : feePending
                  ? FEE_STRUCTURE_LOADING
                  : feeIsFallback
                    ? feeFallbackText(feePercent)
                    : "From Fee structure. Members get the value after the fee."
            }
          />
          <FormField
            label={draft.feeMode === "manual" ? "Members get" : "Partner rate"}
            inputMode="decimal"
            value={draft.rateText}
            onChange={(event) => set({ rateText: event.target.value })}
            state={rateBad ? "invalid" : "default"}
            help={
              rateBad
                ? RATE_RULE
                : draft.feeMode === "auto" && preview != null
                  ? `Members get ${percent(preview)}.`
                  : partnerRate
                    ? `The partner gives ${partnerRate}.`
                    : "The partner gave no rate."
            }
          />
          <FormField
            label="Max cap"
            optional
            inputMode="decimal"
            value={draft.maxCap}
            onChange={(event) => set({ maxCap: event.target.value })}
            help={`Per purchase, after the fee, in ${capCurrency}.`}
          />
        </div>
      </section>

      <section
        aria-labelledby="create-tracking"
        className="flex flex-col gap-3"
      >
        <SectionHead
          id="create-tracking"
          title={`${number + 1} · Tracking period`}
          description="How long a purchase takes to track and to confirm."
        />
        <div className={FRAME}>
          <FormField
            label="Steps"
            as="select"
            value={draft.flow}
            options={[
              { value: "three_step", label: "3 steps" },
              { value: "two_step", label: "2 steps" },
            ]}
            onChange={(event) =>
              set({
                flow:
                  event.target.value === "two_step" ? "two_step" : "three_step",
              })
            }
          />
          {two ? null : (
            <div className="flex flex-wrap gap-4">
              <FormField
                className="flex-[1_1_220px]"
                label="Tracking"
                as="select"
                value={draft.trackingMode}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "manual", label: "Manual" },
                ]}
                onChange={(event) =>
                  set({
                    trackingMode:
                      event.target.value === "manual" ? "manual" : "auto",
                  })
                }
                help={days(partnerDays.tracking)}
              />
              {draft.trackingMode === "manual" ? (
                <FormField
                  className="flex-[1_1_220px]"
                  label="Tracking days"
                  inputMode="numeric"
                  value={draft.trackingDays}
                  onChange={(event) =>
                    set({ trackingDays: event.target.value })
                  }
                />
              ) : null}
            </div>
          )}
          <div className="flex flex-wrap gap-4">
            <FormField
              className="flex-[1_1_220px]"
              label={two ? "Tracking and confirm" : "Confirm"}
              as="select"
              value={draft.confirmMode}
              options={[
                { value: "auto", label: "Auto" },
                { value: "manual", label: "Manual" },
              ]}
              onChange={(event) =>
                set({
                  confirmMode:
                    event.target.value === "manual" ? "manual" : "auto",
                })
              }
              help={days(partnerDays.confirm)}
            />
            {draft.confirmMode === "manual" ? (
              <FormField
                className="flex-[1_1_220px]"
                label={two ? "Tracking and confirm days" : "Confirm days"}
                inputMode="numeric"
                value={draft.confirmDays}
                onChange={(event) => set({ confirmDays: event.target.value })}
              />
            ) : null}
          </div>
        </div>
      </section>

      <section aria-labelledby="create-terms" className="flex flex-col gap-3">
        <SectionHead
          id="create-terms"
          title={`${number + 2} · Terms and conditions`}
          description="The terms members read on this program."
        />
        <div className={FRAME}>
          <FormField
            label="Terms"
            as="select"
            value={draft.termsMode}
            options={[
              { value: "template", label: "Category template" },
              { value: "custom", label: "Custom" },
            ]}
            onChange={(event) =>
              set({
                termsMode:
                  event.target.value === "custom" ? "custom" : "template",
              })
            }
          />
          {draft.termsMode === "template" ? (
            <FormField
              label="Category template"
              as="select"
              value={draft.policyCategoryId}
              disabled={categories.isPending}
              options={[
                { value: "", label: "The program's own category" },
                ...templates.map((row) => ({ value: row.id, label: row.name })),
              ]}
              onChange={(event) =>
                set({ policyCategoryId: event.target.value })
              }
              help={
                categories.isError
                  ? "The category list cannot be read right now."
                  : undefined
              }
            />
          ) : (
            <FormField
              label="Custom terms"
              as="textarea"
              rows={5}
              value={draft.customTerms}
              onChange={(event) => set({ customTerms: event.target.value })}
            />
          )}
        </div>
      </section>

      <section aria-labelledby="create-rules" className="flex flex-col gap-3">
        <SectionHead
          id="create-rules"
          title={`${number + 3} · Program rules`}
          description="Answer before the link is added. The full rules are recorded on the program page."
        />
        <div className={FRAME}>
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="text-ggc-body text-ggc-ink mb-1.5 font-medium">
              Partner allows cashback
            </legend>
            <div className="flex flex-wrap gap-5">
              {(
                [
                  [true, "Yes"],
                  [false, "No"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={label}
                  className="text-ggc-body text-ggc-ink flex items-center gap-2"
                >
                  <input
                    type="radio"
                    name="create-brand-cashback-allowed"
                    className="size-4"
                    checked={draft.cashbackAllowed === value}
                    onChange={() => set({ cashbackAllowed: value })}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </section>
    </>
  );
}
