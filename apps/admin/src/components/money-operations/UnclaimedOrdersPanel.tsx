"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useId, useRef, useState } from "react";
import toast from "react-hot-toast";

import { usePermissions } from "@/hooks/usePermissions";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  claimAttach,
  formatAmounts,
  listUnclaimedConversions,
  previewClaimAttach,
  type ClaimAttachBody,
  type ClaimAttachRefusal,
  type ClaimAttachSummary,
  type ClaimRef,
  type Preview,
  type UnclaimedAttachBlock,
  type UnclaimedList,
  type UnclaimedRow,
} from "@/lib/api/moneyOperationsApi";
import ConfirmMoneyOperation from "./ConfirmMoneyOperation";

const PAGE_SIZE = 50;
const MEMBER_ID = /^[a-f0-9]{24}$/i;

const BLOCK_LABEL: Record<UnclaimedAttachBlock, string> = {
  not_involve: "Not an Involve order",
  partner_rejected: "The partner rejected it",
  partner_status_unknown: "No partner status kept",
  fx_pending: "Waiting for an exchange rate",
  no_order_number: "No order number on the order",
  claims_unreadable: "Claims could not be read",
  claims_conflict: "Two or more members claimed it",
};

const REFUSAL_LABEL: Record<ClaimAttachRefusal, string> = {
  reviewer_required: "No reviewer was recorded",
  reason_required: "A reason is required",
  idempotency_key_required: "The confirmation had no request id",
  user_id_invalid: "That is not a member id",
  lifecycle_unavailable: "The order could not be updated just now",
  not_found: "That conversion does not exist",
  not_involve: "Not an Involve order",
  ambiguous_conversion_id: "More than one stored order has this conversion id",
  already_attached: "This member is already attached to the order",
  already_attached_other_user:
    "Another member is already attached to the order",
  not_quarantined: "No longer held",
  wrong_flag_reason: "This hold cannot be attached here",
  already_has_member: "The order already has a member",
  already_paid: "The order is already paid",
  fx_pending: "Waiting for an exchange rate",
  other_hold_recorded: "Another check also holds this order",
  original_status_missing: "No original status was kept",
  original_status_not_releasable: "The network rejected it",
  integrity_hold: "Failed the integrity check",
  programme_hold: "Partner does not allow cashback",
  user_not_found: "That member does not exist",
  user_disabled: "That member is disabled",
  user_deletion_pending: "That member's account is being deleted",
  preview_stale: "The order changed after the preview. Preview it again.",
  lifecycle_quarantined: "The order is held again",
  // #6358 Part 2 A1b: also the answer to a lost race (the update guard's, or
  // #5185's), not only a lifecycle refusal, so it claims neither.
  lifecycle_rejected:
    "The claim did not go through. If the order is still listed, you can try again.",
  order_compensated: "The member was already compensated for this order",
  no_order_number: "No order number on the order",
  order_number_not_on_order: "That order number is not on this order",
  claims_unreadable: "Claims could not be read",
  claims_conflict: "Two or more members claimed this order",
  claimed_by_other_member: "Another member claimed this order",
};

const STATUS_LABEL: Record<string, string> = {
  approved: "Approved (withdrawable at once)",
  pending: "Pending",
};

/** Bangkok wall-clock time, so the screen reads the same in any browser zone. */
const BANGKOK_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** The label for a code this screen names, or the code itself for one it does not. */
function labelOr(
  code: string,
  labels: Partial<Record<string, string>>,
): string {
  return labels[code] ?? code;
}

function partnerSays(status: string | null): string {
  if (status === "approved") return "Approved";
  if (status === "pending") return "Pending";
  return status ?? "—";
}

function formatOrdered(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : BANGKOK_TIME.format(date);
}

/** A claim from a different programme: both programme ids known and not equal. */
function isAnotherProgramme(ref: ClaimRef, row: UnclaimedRow): boolean {
  return (
    ref.provider_offer_id !== null &&
    row.offer_id !== null &&
    ref.provider_offer_id !== row.offer_id
  );
}

type AttachTarget = {
  row: UnclaimedRow;
  memberId: string;
  orderNumber: string;
};

type AttachPreview = {
  body: ClaimAttachBody;
  response: Preview<ClaimAttachSummary>;
};

/**
 * Admin → Conversion management → Unclaimed (#3108 slice 3). Held untagged
 * Involve orders that no member can see. Read only for everyone; Attach member
 * is for head office with conversion:manage, and goes through a preview, a
 * reason and a logged confirm. The attach refuses an order another member
 * claimed, and a member's claim is shown beside each order it names.
 */
export default function UnclaimedOrdersPanel() {
  const { can, isHq } = usePermissions();
  const canAttach = isHq && can("conversion:manage");
  const [page, setPage] = useState(1);
  const listQuery = useQuery<UnclaimedList>({
    queryKey: ["money-operations", "unclaimed", page],
    queryFn: () => listUnclaimedConversions({ page, limit: PAGE_SIZE }),
  });
  const list = listQuery.data ?? null;
  const loadError = listQuery.error
    ? getApiErrorMessage(listQuery.error, "Couldn't load unclaimed orders.")
    : null;
  const attachOn = canAttach && list?.claims_complete === true;
  const [target, setTarget] = useState<AttachTarget | null>(null);
  const [attachPreview, setAttachPreview] = useState<AttachPreview | null>(
    null,
  );
  const [previewError, setPreviewError] = useState<string | null>(null);
  /** Only the answer to the latest preview request may show a confirm. */
  const previewRequest = useRef(0);
  const memberFieldId = useId();
  const orderFieldId = useId();

  function openAttach(row: UnclaimedRow) {
    previewRequest.current += 1;
    const claimant = row.claimant_ids.length === 1 ? row.claimant_ids[0] : "";
    const claimed = claimant
      ? row.claims.find((ref) => ref.user_id === claimant)
      : undefined;
    setTarget({
      row,
      memberId: claimant,
      orderNumber: claimed?.order_number ?? row.order_numbers[0] ?? "",
    });
    setAttachPreview(null);
    setPreviewError(null);
  }

  /** Clears the attach section without touching the preview request counter. */
  function resetAttach() {
    setTarget(null);
    setAttachPreview(null);
    setPreviewError(null);
  }

  /** Closing also invalidates any preview still in flight. */
  function closeAttach() {
    previewRequest.current += 1;
    resetAttach();
  }

  /** Any change to the member or the order number makes the preview stale. */
  function editTarget(
    patch: Partial<Pick<AttachTarget, "memberId" | "orderNumber">>,
  ) {
    previewRequest.current += 1;
    setTarget((current) => (current ? { ...current, ...patch } : current));
    setAttachPreview(null);
    setPreviewError(null);
  }

  async function requestPreview() {
    if (!target) return;
    const body: ClaimAttachBody = {
      conversion_id: target.row.conversion_id,
      user_id: target.memberId.trim().toLowerCase(),
      order_id: target.orderNumber,
    };
    const request = ++previewRequest.current;
    setAttachPreview(null);
    setPreviewError(null);
    try {
      const response = await previewClaimAttach(body);
      if (request !== previewRequest.current) return;
      setAttachPreview({ body, response });
    } catch (error) {
      if (request !== previewRequest.current) return;
      setPreviewError(
        getApiErrorMessage(error, "Couldn't preview this attach."),
      );
    }
  }

  function goToPage(next: number) {
    closeAttach();
    setPage(next);
  }

  function claimLines(row: UnclaimedRow) {
    if (row.claims.length === 0) return "No claim";
    return row.claims.map((ref) => (
      <div key={ref.claim_id}>
        <Link
          href={`/missing-orders?claim=${encodeURIComponent(ref.claim_id)}`}
          className="text-brand-500 dark:text-brand-400 underline"
        >
          {`Claim by ...${ref.user_id.slice(-6)}`}
        </Link>
        {` · ${ref.order_number}`}
        {isAnotherProgramme(ref, row) ? " (another programme)" : null}
      </div>
    ));
  }

  function actionCell(row: UnclaimedRow) {
    if (row.attach_block) {
      return (
        <span className="text-head-md-desc text-gray-600 dark:text-gray-400">
          {`Cannot attach: ${labelOr(row.attach_block, BLOCK_LABEL)}`}
        </span>
      );
    }
    if (!attachOn) return null;
    return (
      <button
        type="button"
        onClick={() => openAttach(row)}
        className="text-head-sm-desc rounded-lg border border-gray-300 px-2 py-1 dark:border-gray-600"
      >
        Attach member
      </button>
    );
  }

  function attachPreviewView(preview: AttachPreview) {
    const summary = preview.response.summary;
    if (summary.attachable === false) {
      return (
        <p
          className="text-head-md-desc text-gray-600 dark:text-gray-400"
          role="note"
        >
          {`Cannot attach: ${labelOr(summary.refusal, REFUSAL_LABEL)}`}
        </p>
      );
    }
    const amountCurrency = summary.evidence.currency ?? "";
    return (
      <>
        <dl className="text-head-md-desc grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <dt className="text-gray-600">Member</dt>
            <dd>{summary.user_id}</dd>
          </div>
          <div>
            <dt className="text-gray-600">Member market</dt>
            <dd>{summary.after.market ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-gray-600">Sets status to</dt>
            <dd>
              {STATUS_LABEL[summary.restored_status] ?? summary.restored_status}
            </dd>
          </div>
          <div>
            <dt className="text-gray-600">Payout</dt>
            <dd>{`${summary.payout} ${amountCurrency}`}</dd>
          </div>
          <div>
            <dt className="text-gray-600">Sale amount</dt>
            <dd>
              {summary.sale_amount
                ? `${summary.sale_amount} ${amountCurrency}`
                : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-gray-600">Ordered (Bangkok time)</dt>
            <dd>{formatOrdered(summary.evidence.datetime_conversion)}</dd>
          </div>
          <div>
            <dt className="text-gray-600">Order refs</dt>
            <dd>{summary.evidence.merchant_order_refs.join(" · ") || "—"}</dd>
          </div>
          <div>
            <dt className="text-gray-600">Evidence</dt>
            <dd>
              {summary.evidence_kind === "member_claim"
                ? "The member's missing-order claim"
                : "No claim: click-log match only"}
            </dd>
          </div>
        </dl>
        <ConfirmMoneyOperation
          previewToken={preview.response.preview_token}
          confirmLabel="Attach member"
          effect={`Credits order ${preview.body.conversion_id} to member ${preview.body.user_id} and sets it to ${summary.restored_status}. The member sees it in their wallet; the usual withdrawal rules apply.`}
          onConfirm={(fields) => claimAttach({ ...fields, ...preview.body })}
          onDone={(result) => {
            if (result.operation_status === "completed") {
              toast.success("Attached. The change is in the activity log.");
            } else {
              const refusal = String(
                result.reason ?? result.refusal ?? "refused",
              );
              toast.error(`Not attached: ${labelOr(refusal, REFUSAL_LABEL)}`);
            }
            // No counter bump: a preview still in flight lands with no section
            // open, and openAttach clears it. Calling closeAttach here fails the
            // react-hooks/refs lint rule (this callback runs inside render).
            resetAttach();
            void listQuery.refetch();
          }}
        />
      </>
    );
  }

  return (
    <div className="space-y-4">
      <div className="text-head-md-desc rounded-xl border border-gray-200 p-4 dark:border-gray-800">
        <p className="text-gray-800 dark:text-gray-300">
          Orders a partner sent with no member tag. No member sees them. Attach
          one to the member whose missing-order claim names its order number. If
          no claim names it, attach only a single click-log match (#3095): one
          member within two minutes, same device in PostHog.
        </p>
        {list ? (
          <p className="mt-2 text-gray-600 dark:text-gray-400">
            {list.total} unclaimed · payout on this page{" "}
            {formatAmounts(list.payout_by_currency)}
          </p>
        ) : null}
      </div>

      {loadError ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          {loadError}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => void listQuery.refetch()}
          >
            Try again
          </button>
        </p>
      ) : null}
      {!list && !loadError ? (
        <p className="text-head-md-desc text-gray-600">
          Loading unclaimed orders…
        </p>
      ) : null}
      {list && !list.claims_complete ? (
        <p className="text-head-md-desc text-red-600" role="alert">
          Missing-order claims could not be read, so Attach member is off. Try
          again later.
        </p>
      ) : null}
      {list && list.rows.length === 0 ? (
        <p className="text-head-md-desc text-gray-600">
          No unclaimed orders right now.
        </p>
      ) : null}

      {list && list.rows.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-800">
          <table className="text-head-md-desc min-w-full text-left">
            <thead className="text-head-sm-desc bg-gray-50 text-gray-600 uppercase dark:bg-white/[0.02]">
              <tr>
                <th className="px-3 py-2">Order</th>
                <th className="px-3 py-2">Shop</th>
                <th className="px-3 py-2">Partner says</th>
                <th className="px-3 py-2">Payout</th>
                <th className="px-3 py-2">Order number</th>
                <th className="px-3 py-2">Claims</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {list.rows.map((item) => (
                <tr
                  key={item.conversion_id}
                  className={`border-t border-gray-100 dark:border-gray-800 ${target?.row.conversion_id === item.conversion_id ? "bg-brand-50 dark:bg-brand-500/10" : ""}`}
                >
                  <td className="px-3 py-2">
                    <div className="font-mono">{item.conversion_id}</div>
                    <div className="text-gray-600 dark:text-gray-400">
                      {formatOrdered(item.ordered_at)}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    {item.offer_name ?? item.offer_id ?? "—"}
                  </td>
                  <td className="px-3 py-2">
                    {partnerSays(item.partner_status)}
                  </td>
                  <td className="px-3 py-2">
                    {item.payout ?? "—"} {item.currency ?? ""}
                  </td>
                  <td className="px-3 py-2">
                    {item.order_numbers.length > 0
                      ? item.order_numbers.join(" · ")
                      : "—"}
                  </td>
                  <td className="px-3 py-2">{claimLines(item)}</td>
                  <td className="px-3 py-2">{actionCell(item)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {list ? (
        <div className="text-head-md-desc flex items-center justify-between gap-3">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
            className="text-head-sm-desc rounded-lg border border-gray-300 px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600"
          >
            Previous
          </button>
          <span className="text-gray-600 dark:text-gray-400">Page {page}</span>
          <button
            type="button"
            disabled={page * PAGE_SIZE >= list.total}
            onClick={() => goToPage(page + 1)}
            className="text-head-sm-desc rounded-lg border border-gray-300 px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600"
          >
            Next
          </button>
        </div>
      ) : null}

      {target ? (
        <section
          aria-label={`Attach a member to order ${target.row.conversion_id}`}
          className="space-y-3 rounded-xl border border-gray-200 p-4 dark:border-gray-800"
        >
          <h3 className="text-head-md font-semibold text-gray-800 dark:text-white">
            Attach a member to order {target.row.conversion_id}
          </h3>
          <div>
            <label
              htmlFor={memberFieldId}
              className="text-head-sm mb-1 block font-medium text-gray-800 dark:text-gray-300"
            >
              Member id
            </label>
            <input
              id={memberFieldId}
              type="text"
              value={target.memberId}
              readOnly={target.row.claimant_ids.length === 1}
              onChange={(event) => editTarget({ memberId: event.target.value })}
              className="text-head-md-desc w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            />
            {target.row.claimant_ids.length === 0 ? (
              <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                No missing-order claim names this order. Type a member id only
                for the single click-log match (#3095).
              </p>
            ) : null}
          </div>
          <div>
            <label
              htmlFor={orderFieldId}
              className="text-head-sm mb-1 block font-medium text-gray-800 dark:text-gray-300"
            >
              Order number
            </label>
            <select
              id={orderFieldId}
              value={target.orderNumber}
              onChange={(event) =>
                editTarget({ orderNumber: event.target.value })
              }
              className="text-head-md-desc w-full rounded-lg border border-gray-300 px-3 py-2 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            >
              {target.row.order_numbers.map((number) => (
                <option key={number} value={number}>
                  {number}
                </option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!MEMBER_ID.test(target.memberId.trim())}
              onClick={() => void requestPreview()}
              className="text-head-sm bg-brand-500 hover:bg-brand-600 rounded-lg px-4 py-2 font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >
              Preview
            </button>
            <button
              type="button"
              onClick={closeAttach}
              className="text-head-sm-desc rounded-lg border border-gray-300 px-2 py-1 dark:border-gray-600"
            >
              Close
            </button>
          </div>
          {previewError ? (
            <p className="text-head-md-desc text-red-600" role="alert">
              {previewError}
            </p>
          ) : null}
          {attachPreview ? attachPreviewView(attachPreview) : null}
        </section>
      ) : null}
    </div>
  );
}
