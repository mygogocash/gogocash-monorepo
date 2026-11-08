"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { type ChangeEvent, useState } from "react";
import toast from "react-hot-toast";

import SecondaryButton from "@/components/ui/button/SecondaryButton";
import { usePermissions } from "@/hooks/usePermissions";
import {
  TRACKING_TEST_ORDERS_LIMIT,
  TRACKING_TEST_ORDER_PLATFORM_LABEL,
  TRACKING_TEST_ORDER_RESULT_LABEL,
  listTrackingTestOrders,
  recordTrackingTestOrder,
  updateTrackingTestOrderResult,
  type TrackingTestOrder,
  type TrackingTestOrderPlatform,
  type TrackingTestOrderResult,
} from "@/lib/api/trackingTestOrdersApi";
import { formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { opsSearchIdHref } from "@/lib/globalDashboardSearch";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

const QUERY_KEY = ["conversion", "test-orders"] as const;
const RESULTS: readonly TrackingTestOrderResult[] = [
  "waiting",
  "tracked",
  "not_tracked",
];
const INPUT_CLASS =
  "rounded-md border border-gray-300 bg-white px-2 py-1 dark:border-gray-600 dark:bg-gray-900";

type Draft = {
  date: string;
  time: string;
  platform: TrackingTestOrderPlatform;
  appVersion: string;
  device: string;
  shopName: string;
  offerId: string;
  orderNumber: string;
  note: string;
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Today and now in the admin's own time zone, as the date and time inputs read them. */
function emptyDraft(now: Date = new Date()): Draft {
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
    platform: "android",
    appVersion: "",
    device: "",
    shopName: "",
    offerId: "",
    orderNumber: "",
    note: "",
  };
}

function countLine(rows: TrackingTestOrder[]): string {
  const count = `${rows.length} test ${rows.length === 1 ? "order" : "orders"} logged.`;
  return rows.length >= TRACKING_TEST_ORDERS_LIMIT
    ? `${count} Showing the ${TRACKING_TEST_ORDERS_LIMIT} most recent.`
    : count;
}

function phoneOf(row: TrackingTestOrder): string {
  const platform = TRACKING_TEST_ORDER_PLATFORM_LABEL[row.platform];
  return row.device ? `${platform} · ${row.device}` : platform;
}

type PartnerRecordChange =
  | { kind: "keep" }
  | { kind: "set"; id: string }
  | { kind: "clear" }
  | { kind: "invalid" };

/** What the typed partner record id asks for: nothing, a link, a clear, or a refusal (#3133). */
function partnerRecordChange(
  row: TrackingTestOrder,
  typed: string | undefined,
): PartnerRecordChange {
  if (typed === undefined) return { kind: "keep" };
  const next = typed.trim();
  if (next === (row.conversionId ?? "")) return { kind: "keep" };
  if (next === "") return { kind: "clear" };
  if (/^\d{1,16}$/.test(next)) return { kind: "set", id: next };
  return { kind: "invalid" };
}

/**
 * Admin → Conversion Management → Test orders (#3133 B4).
 *
 * Staff record each real test purchase (every app release and every Monday,
 * Android and iPhone, top shops): who, when, phone, app version, shop and the
 * result. HQ only, like the API. Recording and setting a result mirror the
 * API's `support` floor; the API stays the enforcement and logs every save.
 */
export default function TrackingTestOrdersPanel() {
  const { apiRole, isHq } = usePermissions();
  const canRecord = isHq && meetsApiRoleFloor(apiRole, "support");
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => emptyDraft());
  const [choices, setChoices] = useState<
    Record<string, TrackingTestOrderResult>
  >({});
  const [recordIds, setRecordIds] = useState<Record<string, string>>({});

  const query = useQuery<TrackingTestOrder[]>({
    queryKey: QUERY_KEY,
    queryFn: () => listTrackingTestOrders(),
    enabled: isHq,
  });
  const record = useMutation({
    mutationFn: recordTrackingTestOrder,
    onSuccess: () => {
      toast.success("Test order saved. It is in the activity log.");
      setDraft(emptyDraft());
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Couldn't save the test order."));
    },
  });
  const setResult = useMutation({
    mutationFn: (input: {
      id: string;
      result: TrackingTestOrderResult;
      conversionId?: string | null;
    }) =>
      updateTrackingTestOrderResult(
        input.id,
        input.conversionId === undefined
          ? { result: input.result }
          : { result: input.result, conversionId: input.conversionId },
      ),
    onSuccess: (row) => {
      toast.success(
        `Result saved as "${TRACKING_TEST_ORDER_RESULT_LABEL[row.result]}".`,
      );
      setChoices((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      setRecordIds((prev) => {
        const next = { ...prev };
        delete next[row.id];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Couldn't save the result."));
    },
  });

  if (!isHq) {
    return (
      <p className="text-head-md-desc text-gray-600 dark:text-gray-400">
        The test-order log is for head-office admins only.
      </p>
    );
  }

  const rows = query.data ?? null;
  const loadError = query.error
    ? getApiErrorMessage(query.error, "Couldn't load the test orders.")
    : null;
  const field =
    (key: keyof Draft) =>
    (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setDraft((prev) => ({ ...prev, [key]: event.target.value }));

  const submit = () => {
    const testedAt = new Date(`${draft.date}T${draft.time}`);
    if (!draft.date || !draft.time || Number.isNaN(testedAt.getTime())) {
      toast.error("Enter the date and time of the test purchase.");
      return;
    }
    const offerText = draft.offerId.trim();
    const offerId = offerText === "" ? undefined : Number(offerText);
    if (
      offerId !== undefined &&
      !(Number.isSafeInteger(offerId) && offerId > 0)
    ) {
      toast.error("The offer id is a whole number.");
      return;
    }
    if (!draft.appVersion.trim() || !draft.shopName.trim()) {
      toast.error("Enter the app version and the shop.");
      return;
    }
    record.mutate({
      testedAt: testedAt.toISOString(),
      platform: draft.platform,
      appVersion: draft.appVersion,
      device: draft.device,
      shopName: draft.shopName,
      offerId,
      orderNumber: draft.orderNumber,
      note: draft.note,
    });
  };

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          A real test purchase on every app release and every Monday, on Android
          and iPhone, at the top shops. Record when it was made, the phone, the
          app version and the shop, then set the result once the order shows in
          the app (Tracked) or does not come (Not tracked). Every save is in the
          activity log.
        </p>
        {rows ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {countLine(rows)}
          </p>
        ) : null}
        {!canRecord ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            Recording a test order needs the Editor role (support) or higher.
          </p>
        ) : null}
      </div>

      {canRecord ? (
        <form
          aria-label="Record a test order"
          className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            {/* Each control carries its own aria-label: a wrapping label's
                text would also hold a select's option words. */}
            <label className="flex flex-wrap items-center gap-2">
              Date
              <input
                aria-label="Date"
                type="date"
                value={draft.date}
                onChange={field("date")}
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Time
              <input
                aria-label="Time"
                type="time"
                step={60}
                value={draft.time}
                onChange={field("time")}
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Phone
              <select
                aria-label="Phone"
                value={draft.platform}
                onChange={field("platform")}
                className={INPUT_CLASS}
              >
                <option value="android">
                  {TRACKING_TEST_ORDER_PLATFORM_LABEL.android}
                </option>
                <option value="ios">
                  {TRACKING_TEST_ORDER_PLATFORM_LABEL.ios}
                </option>
              </select>
            </label>
            <label className="flex flex-wrap items-center gap-2">
              App version
              <input
                aria-label="App version"
                value={draft.appVersion}
                onChange={field("appVersion")}
                placeholder="1.0.12 (49)"
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Phone model
              <input
                aria-label="Phone model"
                value={draft.device}
                onChange={field("device")}
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Shop
              <input
                aria-label="Shop"
                value={draft.shopName}
                onChange={field("shopName")}
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Offer id
              <input
                aria-label="Offer id"
                inputMode="numeric"
                value={draft.offerId}
                onChange={field("offerId")}
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Order number
              <input
                aria-label="Order number"
                value={draft.orderNumber}
                onChange={field("orderNumber")}
                className={INPUT_CLASS}
              />
            </label>
            <label className="flex flex-wrap items-center gap-2">
              Note
              <input
                aria-label="Note"
                value={draft.note}
                onChange={field("note")}
                className={INPUT_CLASS}
              />
            </label>
            <SecondaryButton
              variant="blue"
              type="submit"
              disabled={record.isPending}
            >
              {record.isPending ? "Saving…" : "Save test order"}
            </SecondaryButton>
          </div>
        </form>
      ) : null}

      {loadError ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {loadError}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void query.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!rows && !loadError ? (
        <p className="text-head-md-desc text-gray-600">Loading test orders…</p>
      ) : null}
      {rows && rows.length === 0 ? (
        <p className="text-head-md-desc text-gray-600">No test orders yet.</p>
      ) : null}

      {rows && rows.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="text-head-md-desc min-w-full text-left">
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Shop</th>
                <th className="px-3 py-2">Offer id</th>
                <th className="px-3 py-2">Phone</th>
                <th className="px-3 py-2">App version</th>
                <th className="px-3 py-2">Order number</th>
                <th className="px-3 py-2">Result</th>
                <th className="px-3 py-2">Recorded by</th>
                {canRecord ? <th className="px-3 py-2">Set result</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const choice = choices[row.id] ?? row.result;
                const change = partnerRecordChange(row, recordIds[row.id]);
                const saving =
                  setResult.isPending && setResult.variables?.id === row.id;
                return (
                  <tr
                    key={row.id}
                    className="border-t border-gray-100 align-top dark:border-gray-800"
                  >
                    <td className="px-3 py-2 whitespace-nowrap">
                      {formatDateTime(row.testedAt, { seconds: false })}
                    </td>
                    <td className="max-w-md px-3 py-2 break-words whitespace-pre-wrap">
                      {row.shopName}
                      {row.note ? ` (${row.note})` : ""}
                    </td>
                    <td className="px-3 py-2">{row.offerId ?? "—"}</td>
                    <td className="px-3 py-2">{phoneOf(row)}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {row.appVersion}
                    </td>
                    <td className="px-3 py-2">{row.orderNumber ?? "—"}</td>
                    <td className="px-3 py-2">
                      <span className="flex flex-wrap gap-x-2">
                        {TRACKING_TEST_ORDER_RESULT_LABEL[row.result]}
                        {row.conversionId ? (
                          <Link
                            href={opsSearchIdHref(row.conversionId)}
                            className="text-brand-500 dark:text-brand-400 font-mono underline"
                          >
                            {row.conversionId}
                          </Link>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-3 py-2">{row.recordedBy || "—"}</td>
                    {canRecord ? (
                      <td className="px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label="Result"
                            value={choice}
                            disabled={setResult.isPending}
                            onChange={(event) => {
                              const value = event.target
                                .value as TrackingTestOrderResult;
                              setChoices((prev) => ({
                                ...prev,
                                [row.id]: value,
                              }));
                            }}
                            className={INPUT_CLASS}
                          >
                            {RESULTS.map((result) => (
                              <option key={result} value={result}>
                                {TRACKING_TEST_ORDER_RESULT_LABEL[result]}
                              </option>
                            ))}
                          </select>
                          <input
                            aria-label="Partner record id"
                            inputMode="numeric"
                            value={recordIds[row.id] ?? row.conversionId ?? ""}
                            disabled={setResult.isPending}
                            onChange={(event) => {
                              const value = event.target.value;
                              setRecordIds((prev) => ({
                                ...prev,
                                [row.id]: value,
                              }));
                            }}
                            className={INPUT_CLASS}
                          />
                          <SecondaryButton
                            variant="blue"
                            disabled={
                              (choice === row.result &&
                                change.kind === "keep") ||
                              setResult.isPending
                            }
                            onClick={() => {
                              if (change.kind === "invalid") {
                                toast.error(
                                  "The partner record id is 1 to 16 digits.",
                                );
                                return;
                              }
                              setResult.mutate({
                                id: row.id,
                                result: choice,
                                ...(change.kind === "set"
                                  ? { conversionId: change.id }
                                  : change.kind === "clear"
                                    ? { conversionId: null }
                                    : {}),
                              });
                            }}
                          >
                            {saving ? "Saving…" : "Save result"}
                          </SecondaryButton>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
