"use client";

import { useId, useState } from "react";

import type {
  TrackingTestOrder,
  TrackingTestOrderResult,
} from "@/lib/api/trackingTestOrdersApi";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import StatusPill from "../ui/StatusPill";
import {
  TEST_ORDER_FIELDS,
  TEST_ORDER_RESULTS,
  partnerRecordChange,
  phoneWords,
  resultTone,
  resultWords,
} from "./testOrdersModel";

const RESULT_OPTIONS = TEST_ORDER_RESULTS.map((result) => ({
  value: result,
  label: resultWords(result),
}));

export type ResultSave = {
  id: string;
  result: TrackingTestOrderResult;
  /** Left out keeps the link; null clears it. */
  conversionId?: string | null;
};

type Props = {
  row: TrackingTestOrder;
  /** Editor (support) and up, head office: the result can be set. */
  canSet: boolean;
  onClose: () => void;
  onSave: (input: ResultSave) => void;
  /** A save of either kind is running on this page: every write waits. */
  locked: boolean;
  /** This row's own result save is running. */
  saving: boolean;
  /** The last result save's failure for this row; null for none. */
  error: unknown;
  onCheck: () => void;
};

/**
 * Board "Side panel": one test order, and for an Editor and up the result
 * with an optional partner record id. The page keys it by the row's id, so
 * a choice typed for one order never carries to another.
 */
export default function TestOrderPanel({
  row,
  canSet,
  onClose,
  onSave,
  locked,
  saving,
  error,
  onCheck,
}: Props) {
  const idBase = useId();
  // Edits are judged against the order as it was when the panel opened, so a
  // re-read that brings another admin's change never turns an untouched
  // field into a write (#7481 review).
  const [base, setBase] = useState(row);
  const [choice, setChoice] = useState<TrackingTestOrderResult>(row.result);
  const [recordId, setRecordId] = useState(row.conversionId ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const change = partnerRecordChange(base, recordId);
  const unchanged = choice === base.result && change.kind === "keep";
  const moved = rowMoved(base, row);
  // The order now says what the admin typed: usually their own save, read
  // back before the panel closes (#7481 review). Nothing is left to save.
  const matchesDraft =
    choice === row.result && partnerRecordChange(row, recordId).kind === "keep";
  if (moved && (unchanged || matchesDraft)) {
    // Nothing typed yet, or the typing is already saved: follow the order as
    // it is now.
    setBase(row);
    setChoice(row.result);
    setRecordId(row.conversionId ?? "");
  }
  // Something typed, and the order changed under it: saving waits until the
  // admin starts again from the latest.
  const stale = moved && !unchanged && !matchesDraft;
  const recordField = `${idBase}-record`;

  function startFromLatest() {
    setBase(row);
    setChoice(row.result);
    setRecordId(row.conversionId ?? "");
    setProblem(null);
  }

  function save() {
    // The button is off while locked; the page also refuses a second send.
    if (unchanged || stale) return;
    if (change.kind === "invalid") {
      setProblem("The partner record id is 1 to 16 digits.");
      document.getElementById(recordField)?.focus();
      return;
    }
    setProblem(null);
    onSave({
      id: row.id,
      result: choice,
      ...(change.kind === "set"
        ? { conversionId: change.id }
        : change.kind === "clear"
          ? { conversionId: null }
          : {}),
    });
  }

  return (
    <DetailPanel
      open
      recordId={row.id}
      title={row.shopName}
      status={
        <StatusPill
          label={resultWords(row.result)}
          tone={resultTone(row.result)}
        />
      }
      filedAt={row.testedAt}
      density="roomy"
      onClose={onClose}
      closeLabel="Close test order"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            Close
          </Button>
          {canSet ? (
            <Button
              type="button"
              variant="primary"
              disabled={locked || unchanged || stale}
              onClick={save}
            >
              {saving ? "Saving…" : "Save result"}
            </Button>
          ) : null}
        </div>
      }
    >
      <DetailPanelSection title="Test purchase">
        <KeyValueList
          parts={[
            {
              items: [
                { label: "Phone", value: phoneWords(row) },
                { label: "App version", value: row.appVersion, mono: true },
                {
                  label: "Offer id",
                  value:
                    row.offerId !== null ? String(row.offerId) : EMPTY_VALUE,
                  mono: row.offerId !== null,
                },
                {
                  label: "Order number",
                  value: row.orderNumber ?? EMPTY_VALUE,
                  mono: row.orderNumber !== null,
                  ...(row.orderNumber
                    ? {
                        copy: {
                          text: row.orderNumber,
                          label: "Copy order number",
                        },
                      }
                    : {}),
                },
                { label: "Note", value: row.note ?? EMPTY_VALUE },
                { label: "Recorded by", value: row.recordedBy || EMPTY_VALUE },
                {
                  label: "Result set",
                  value: row.resultUpdatedAt
                    ? `${formatDateTimeLine(row.resultUpdatedAt)}${
                        row.resultUpdatedBy ? ` · ${row.resultUpdatedBy}` : ""
                      }`
                    : "Not set yet",
                  tone: row.resultUpdatedAt ? undefined : "muted",
                },
              ],
            },
          ]}
        />
      </DetailPanelSection>

      {canSet ? (
        <DetailPanelSection title="Result">
          <div className="flex flex-col gap-4">
            <FormField
              as="select"
              label="Result"
              options={RESULT_OPTIONS}
              value={choice}
              disabled={locked}
              onChange={(event) =>
                setChoice(event.target.value as TrackingTestOrderResult)
              }
            />
            <FormField
              id={recordField}
              label="Partner record id"
              optional
              mono
              inputMode="numeric"
              value={recordId}
              disabled={locked}
              state={problem ? "invalid" : "default"}
              help={
                problem ??
                "The conversion the partner sent for this order. Clear it to remove the link."
              }
              onChange={(event) => {
                setRecordId(event.target.value);
                setProblem(null);
              }}
            />
            {stale ? (
              <div className="flex flex-col items-start gap-2">
                <p role="alert" className="text-ggc-body text-ggc-ink m-0">
                  {staleWords(row)}
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={startFromLatest}
                >
                  Start again from the latest
                </Button>
              </div>
            ) : null}
            <ErrorLine
              error={error}
              op="write"
              about="Could not save the result."
              fields={TEST_ORDER_FIELDS}
              onFixField={(field) => {
                if (field === "conversion_id") {
                  document.getElementById(recordField)?.focus();
                }
              }}
              onCheck={onCheck}
            />
          </div>
        </DetailPanelSection>
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          Setting a result needs the Editor role (support) or higher.
        </p>
      )}
    </DetailPanel>
  );
}

/** The order's result or partner record changed since the panel opened. */
function rowMoved(base: TrackingTestOrder, row: TrackingTestOrder): boolean {
  return (
    base.result !== row.result ||
    (base.conversionId ?? null) !== (row.conversionId ?? null)
  );
}

function staleWords(row: TrackingTestOrder): string {
  const link = row.conversionId
    ? `partner record ${row.conversionId}`
    : "no partner record";
  return `This order changed while you were editing: it is now ${resultWords(row.result)}, with ${link}. If that is already your change, there is nothing more to save.`;
}
