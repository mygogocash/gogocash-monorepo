"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { CouponData } from "@/types/coupon";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { copyRateWords } from "../coupon-insight/couponInsightModel";
import { loadCouponNumbers, recordUse } from "./couponApi";
import {
  couponAudienceWords,
  couponCodesAmountLabel,
  couponDiscountLimitsLine,
  couponStatusWords,
  couponUsesPerMemberLabel,
  couponValidDatesLine,
} from "./couponsModel";

export type CouponNumbersPanelProps = {
  open: boolean;
  coupon: CouponData | null;
  onClose: () => void;
  onEdit?: () => void;
  returnFocus?: () => HTMLElement | null;
  canManage: boolean;
  now?: Date;
};

/**
 * Board 1B · One coupon's numbers: code + Copy, brand, discount/limits,
 * valid dates, audience, detail views, code copies, uses, Record a use.
 */
export default function CouponNumbersPanel({
  open,
  coupon,
  onClose,
  onEdit,
  returnFocus,
  canManage,
  // eslint-disable-next-line react-hooks/purity -- the clock for callers that pass none; tests pass their own
  now = new Date(),
}: CouponNumbersPanelProps) {
  const queryClient = useQueryClient();
  const [referenceId, setReferenceId] = useState("");
  const [occurredAt, setOccurredAt] = useState(() => localDateTimeValue());
  const [recordError, setRecordError] = useState<string | null>(null);

  const numbersQ = useQuery({
    queryKey: ["coupon-numbers", coupon?._id],
    queryFn: () => loadCouponNumbers(coupon!._id),
    enabled: open && Boolean(coupon?._id),
    retry: false,
  });

  const recordMutation = useMutation({
    mutationFn: () =>
      recordUse(coupon!._id, {
        referenceId: referenceId.trim(),
        occurredAt: new Date(occurredAt).toISOString(),
      }),
    onSuccess: async () => {
      setRecordError(null);
      setReferenceId("");
      await queryClient.invalidateQueries({
        queryKey: ["coupon-numbers", coupon?._id],
      });
    },
    onError: (error) => {
      setRecordError(getApiErrorMessage(error, "Could not record this use"));
    },
  });

  if (!coupon) {
    return (
      <DetailPanel
        open={open}
        title="One coupon's numbers"
        density="roomy"
        onClose={onClose}
        closeLabel="Close coupon"
        returnFocus={returnFocus}
      >
        <StateBlock variant="empty" title="Pick a coupon" />
      </DetailPanel>
    );
  }

  const status = couponStatusWords(coupon, now);
  const { discount, limits } = couponDiscountLimitsLine(coupon);
  // Support+ with coupon:manage (API `@Roles('support')`). Mock answers
  // Record a use via mockCouponRedemptions (#4237) — never hide it in mock.
  const canRecord = canManage;

  return (
    <DetailPanel
      open={open}
      title={coupon.name?.trim() || "One coupon's numbers"}
      density="roomy"
      status={
        status === "Off" || status === "Run out" ? (
          <StatusPill
            label={status}
            tone={status === "Off" ? "neutral" : "warning"}
          />
        ) : (
          <StatusPill status={status} />
        )
      }
      onClose={onClose}
      closeLabel="Close coupon"
      returnFocus={returnFocus}
      recordId={coupon._id}
      footer={
        onEdit && canManage ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onEdit}>
              Edit
            </Button>
          </div>
        ) : undefined
      }
    >
      <DetailPanelSection title="Coupon">
        <KeyValueList
          parts={[
            {
              items: [
                {
                  label: "Code",
                  value: coupon.code?.trim() || "No code",
                  mono: Boolean(coupon.code?.trim()),
                  copy: coupon.code?.trim()
                    ? {
                        text: coupon.code,
                        label: `Copy code ${coupon.code}`,
                      }
                    : undefined,
                },
                {
                  label: "Brand",
                  value:
                    coupon.offer_id?.offer_name_display ||
                    coupon.offer_id?.offer_name ||
                    "—",
                },
                { label: "Discount", value: discount },
                { label: "Limits", value: limits },
                { label: "Valid", value: couponValidDatesLine(coupon) },
                {
                  label: "Who can see it",
                  value: couponAudienceWords(coupon),
                },
                {
                  label: "Uses per member",
                  value: couponUsesPerMemberLabel(coupon),
                },
                {
                  label: "Codes",
                  value: couponCodesAmountLabel(coupon),
                },
              ],
            },
          ]}
        />
      </DetailPanelSection>

      <DetailPanelSection title="Numbers">
        {numbersQ.isLoading ? (
          <StateBlock
            variant="loading"
            shape="lines"
            label="Loading this coupon's numbers"
          />
        ) : null}
        {numbersQ.isError ? (
          <StateBlock
            variant="error"
            what="this coupon's numbers"
            reason={getApiErrorMessage(
              numbersQ.error,
              "The coupon insights request failed",
            )}
            onRetry={() => void numbersQ.refetch()}
          />
        ) : null}
        {numbersQ.data ? (
          <KeyValueList
            parts={[
              {
                items: [
                  {
                    label: "Detail views",
                    value: numbersQ.data.metrics.detailViews.toLocaleString(),
                  },
                  {
                    label: "Code copied",
                    value: numbersQ.data.metrics.codeCopies.toLocaleString(),
                  },
                  {
                    label: "Copy rate",
                    // The server sends a percentage already (13.5 is 13.5%).
                    value: copyRateWords(numbersQ.data.metrics.copyRate),
                  },
                  {
                    label: "Uses recorded",
                    // guard-ok: money-fraction-digits usageAmount counts recorded uses, not money
                    value: numbersQ.data.metrics.usageAmount.toLocaleString(),
                  },
                ],
              },
            ]}
          />
        ) : null}
        {numbersQ.data && numbersQ.data.redemptions.data.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {numbersQ.data.redemptions.data.map((row) => (
              <li
                key={row.id}
                className="border-ggc-line rounded-ggc-md border px-3 py-2"
              >
                <p className="text-ggc-body text-ggc-ink m-0 font-medium">
                  {row.referenceId}
                </p>
                <p className="text-ggc-caption text-ggc-ink-muted m-0">
                  {formatDateTimeLine(row.usedAt)}
                </p>
              </li>
            ))}
          </ul>
        ) : null}
      </DetailPanelSection>

      {canRecord ? (
        <DetailPanelSection title="Record a use">
          {recordError ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {recordError}
            </p>
          ) : null}
          <FormField
            label="Reference"
            id="coupon-record-ref"
            value={referenceId}
            onChange={(e) => setReferenceId(e.target.value)}
            placeholder="Order or partner id"
          />
          <FormField
            label="When"
            id="coupon-record-when"
            type="datetime-local"
            value={occurredAt}
            onChange={(e) => setOccurredAt(e.target.value)}
          />
          <Button
            type="button"
            variant="primary"
            disabled={
              recordMutation.isPending || !referenceId.trim() || !occurredAt
            }
            onClick={() => recordMutation.mutate()}
          >
            {recordMutation.isPending ? "Recording…" : "Record a use"}
          </Button>
        </DetailPanelSection>
      ) : null}
    </DetailPanel>
  );
}

function localDateTimeValue(date = new Date()): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}
