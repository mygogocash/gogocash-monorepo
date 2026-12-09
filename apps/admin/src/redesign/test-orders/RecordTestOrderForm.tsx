"use client";

import { type ChangeEvent, useId, useState } from "react";

import {
  TRACKING_TEST_ORDER_PLATFORM_LABEL,
  type RecordTrackingTestOrderInput,
} from "@/lib/api/trackingTestOrdersApi";

import Button from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import {
  TEST_ORDER_FIELDS,
  checkDraft,
  emptyDraft,
  type DraftField,
  type TestOrderDraft,
} from "./testOrdersModel";

const CARD =
  "rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5";

const PHONE_OPTIONS = [
  { value: "android", label: TRACKING_TEST_ORDER_PLATFORM_LABEL.android },
  { value: "ios", label: TRACKING_TEST_ORDER_PLATFORM_LABEL.ios },
] as const;

/** The server's field name for each draft field, for the error line's focus. */
const SERVER_FIELD: Readonly<Record<string, DraftField>> = {
  tested_at: "date",
  platform: "platform",
  app_version: "appVersion",
  device: "device",
  shop_name: "shopName",
  offer_id: "offerId",
  order_number: "orderNumber",
  note: "note",
};

type Props = {
  /** Sends the save; resolves true when the server saved it, so the form empties. */
  onRecord: (input: RecordTrackingTestOrderInput) => Promise<boolean>;
  /** A save of either kind is running on this page: every write waits. */
  locked: boolean;
  /** This form's own save is running. */
  saving: boolean;
  /** The last save's failure, as the client rejected it; null for none. */
  error: unknown;
  /** No answer came: re-read the list to see whether it was saved. */
  onCheck: () => void;
};

/**
 * Board "Record a test order": one card, 36px fields in a grid, Save test
 * order. The draft is checked against the API's own limits before sending;
 * the first field to fix takes focus and says why.
 */
export default function RecordTestOrderForm({
  onRecord,
  locked,
  saving,
  error,
  onCheck,
}: Props) {
  const idBase = useId();
  const [draft, setDraft] = useState<TestOrderDraft>(() => emptyDraft());
  const [problem, setProblem] = useState<{
    field: DraftField;
    text: string;
  } | null>(null);

  const idOf = (field: DraftField) => `${idBase}-${field}`;
  const focusField = (field: DraftField) =>
    document.getElementById(idOf(field))?.focus();

  const change =
    (field: DraftField) =>
    (
      event: ChangeEvent<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >,
    ) => {
      const value = event.target.value;
      setDraft((prev) => ({ ...prev, [field]: value }));
      if (problem?.field === field) setProblem(null);
    };

  const fieldState = (field: DraftField) =>
    problem?.field === field ? "invalid" : "default";
  const fieldHelp = (field: DraftField, help?: string) =>
    problem?.field === field ? problem.text : help;

  async function submit() {
    if (locked) return;
    const check = checkDraft(draft);
    if (!check.ok) {
      setProblem({ field: check.field, text: check.text });
      focusField(check.field);
      return;
    }
    setProblem(null);
    const saved = await onRecord(check.input);
    if (saved) setDraft(emptyDraft());
  }

  return (
    <form
      aria-labelledby={`${idBase}-title`}
      className={CARD}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id={`${idBase}-title`}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Record a test order
        </h2>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Every save is in the activity log.
        </p>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <FormField
          id={idOf("date")}
          label="Date"
          type="date"
          value={draft.date}
          onChange={change("date")}
          state={fieldState("date")}
          help={fieldHelp("date")}
          disabled={locked}
        />
        <FormField
          id={idOf("time")}
          label="Time"
          type="time"
          step={60}
          value={draft.time}
          onChange={change("time")}
          state={fieldState("time")}
          help={fieldHelp("time")}
          disabled={locked}
        />
        <FormField
          as="select"
          id={idOf("platform")}
          label="Phone"
          options={PHONE_OPTIONS}
          value={draft.platform}
          onChange={change("platform")}
          disabled={locked}
        />
        <FormField
          id={idOf("appVersion")}
          label="App version"
          placeholder="1.0.12 (49)"
          value={draft.appVersion}
          onChange={change("appVersion")}
          state={fieldState("appVersion")}
          help={fieldHelp("appVersion")}
          disabled={locked}
        />
        <FormField
          id={idOf("shopName")}
          label="Shop"
          value={draft.shopName}
          onChange={change("shopName")}
          state={fieldState("shopName")}
          help={fieldHelp("shopName")}
          disabled={locked}
        />
        <FormField
          id={idOf("offerId")}
          label="Offer id"
          optional
          inputMode="numeric"
          mono
          value={draft.offerId}
          onChange={change("offerId")}
          state={fieldState("offerId")}
          help={fieldHelp("offerId")}
          disabled={locked}
        />
        <FormField
          id={idOf("device")}
          label="Phone model"
          optional
          value={draft.device}
          onChange={change("device")}
          state={fieldState("device")}
          help={fieldHelp("device")}
          disabled={locked}
        />
        <FormField
          id={idOf("orderNumber")}
          label="Order number"
          optional
          mono
          value={draft.orderNumber}
          onChange={change("orderNumber")}
          state={fieldState("orderNumber")}
          help={fieldHelp("orderNumber")}
          disabled={locked}
        />
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <FormField
          id={idOf("note")}
          className="min-w-0 flex-[1_1_320px]"
          label="Note"
          optional
          value={draft.note}
          onChange={change("note")}
          state={fieldState("note")}
          help={fieldHelp("note")}
          disabled={locked}
        />
        <Button type="submit" variant="primary" disabled={locked}>
          {saving ? "Saving…" : "Save test order"}
        </Button>
      </div>
      <ErrorLine
        error={error}
        op="write"
        about="Could not save the test order."
        fields={TEST_ORDER_FIELDS}
        onFixField={(field) => {
          const own = SERVER_FIELD[field];
          if (own) focusField(own);
        }}
        onCheck={onCheck}
      />
    </form>
  );
}
