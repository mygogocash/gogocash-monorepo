"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { buildWithdrawRowActions } from "@/components/withdraw/withdrawRowActions";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { isValidTxHash } from "@/lib/formValidation";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { DataWithdrawsList } from "@/types/api";
import { pathImage } from "@/utils/helper";

import { EMPTY_VALUE, formatDateTimeParts } from "../format";
import DetailPanel from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import StatusPill from "../ui/StatusPill";
import {
  confirmManualPayoutPaid,
  markPaidErrorMessage,
  reasonsFromFields,
  submitWithdrawDecision,
  type FixReasonKey,
  type WithdrawDecision,
} from "./withdrawActions";
import {
  amountLines,
  correctionFieldsText,
  isBankTransfer,
  isManualPayoutDue,
  isOpenRequest,
  manualPayoutTuple,
  memberName,
  memberWords,
  payoutExpiry,
  payToLines,
  withdrawBoardPill,
  withdrawDisplayStatus,
} from "./withdrawModel";
import {
  AmountBox,
  AskFields,
  ConfirmNote,
  CryptoPayoutBox,
  ExpiryNote,
  FixBoxes,
  PANEL_PRIMARY,
  PANEL_RETURNED,
  PANEL_SECONDARY,
  PayToList,
  RecordLabel,
  RecordNote,
  RecordPhoto,
  RejectReason,
  SlipField,
  StatusChoices,
  TxHashStep,
  type StatusOption,
} from "./WithdrawPanelParts";

type Props = {
  row: DataWithdrawsList;
  /** Approve, reject, ask and record a returned transfer (see withdrawActions). */
  canDecide: boolean;
  /** Confirm a manual crypto payout was paid. */
  canMarkPaid: boolean;
  onClose: () => void;
  /** After the API accepted an action: what happened, in the past tense. */
  onDone: (confirmation: string) => void;
};

type Choice = "approve" | "reject" | "ask";

const FILE_INPUT =
  "font-ggc text-ggc-body text-ggc-ink-muted file:rounded-ggc-md file:border-ggc-line file:bg-ggc-surface-raised file:text-ggc-ink file:font-ggc file:mr-3 file:border file:border-solid file:px-3 file:py-1.5 file:font-medium";

function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-ggc-caption text-ggc-danger m-0">
      {children}
    </p>
  );
}

function sameReasons(a: readonly FixReasonKey[], b: readonly FixReasonKey[]) {
  return [...a].sort().join(",") === [...b].sort().join(",");
}

/**
 * The day the member was told the payout-details deadline falls on, read from
 * the API's stored `payout_correction_expires_at` (#3473). The API stores
 * midnight starting the next Bangkok day, and its notice names the instant
 * before that (`expiresAt - 1 ms`), so the note prints the day of that instant.
 * The row type does not declare the field, so it is read through a local cast,
 * as `rejectionCodeOf` reads its code. `null` when nothing is stored (the
 * deadline is cleared while the member is held), and the note then carries no
 * date.
 */
function storedDeadlineDay(row: object): string | null {
  const stored = (
    row as { payout_correction_expires_at?: string | Date | null }
  ).payout_correction_expires_at;
  if (!stored) return null;
  const deadline = new Date(stored);
  if (Number.isNaN(deadline.getTime())) return null;
  return formatDateTimeParts(new Date(deadline.getTime() - 1)).date;
}

/**
 * The side panel for one withdrawal (board `Panel.dc.html` and its stage
 * boards). Bank requests waiting on the admin get the decision: Approve with
 * the slip and a footer confirm, Reject with a reason, or Ask the member to
 * update details. A pending manual crypto payout gets "Mark as paid". An
 * approved bank transfer can be recorded as returned. Everything else is a
 * record of what happened.
 */
export default function WithdrawPanel({
  row,
  canDecide,
  canMarkPaid,
  onClose,
  onDone,
}: Props) {
  const status = withdrawDisplayStatus(row);
  const awaiting = status === "awaiting_payout_details";
  const bank = isBankTransfer(row);
  const deciding = canDecide && bank && isOpenRequest(status);
  const amounts = amountLines(row);
  const name = memberName(row);
  // The decision sentences name somebody even without a username.
  const who = memberWords(row);
  const storedSlip = String(row.slip_file ?? "").trim();
  const storedReasons = reasonsFromFields(row.payout_correction_fields);
  const expiry = awaiting ? payoutExpiry(row) : null;
  const expired = status === "expired" ? payoutExpiry(row) : null;
  const expiredOn = status === "expired" ? storedDeadlineDay(row) : null;
  const expiredLead = expiredOn ? `Expired on ${expiredOn}.` : "Expired.";
  const settled =
    status === "approved" || status === "paid" || status === "completed";

  const [choice, setChoice] = useState<Choice>(awaiting ? "ask" : "approve");
  const [slip, setSlip] = useState<File | null>(null);
  const slipUrl = useObjectUrl(slip);
  const [reason, setReason] = useState("");
  const [askReasons, setAskReasons] = useState<FixReasonKey[]>(
    awaiting ? storedReasons : [],
  );
  const [askNote, setAskNote] = useState(
    awaiting ? (row.payout_correction_note ?? "") : "",
  );
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Transfer returned (#3113).
  const canRecordReturn =
    canDecide && bank && status === "approved" && !row.parent_withdraw_id;
  const [returning, setReturning] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [returnEvidence, setReturnEvidence] = useState<File | null>(null);
  const [returnReasons, setReturnReasons] = useState<FixReasonKey[]>([
    "account_number",
    "bank_name",
  ]);
  const [returnNote, setReturnNote] = useState("");

  // Mark as paid (manual crypto).
  const manualPending = isManualPayoutDue(row);
  const manualDue = canMarkPaid && manualPending;
  const tuple = manualPayoutTuple(row);
  const [paying, setPaying] = useState(false);
  const [txHash, setTxHash] = useState("");
  const [verified, setVerified] = useState(false);

  async function run(decision: WithdrawDecision, confirmation: string) {
    setBusy(true);
    setError(null);
    try {
      await submitWithdrawDecision(row._id, decision);
      onDone(confirmation);
    } catch (err) {
      // Every server guard lands here: an illegal transition, missing
      // evidence, a frozen wallet, the settlement switch, or the
      // Accountant-only approval (which names the role to ask for).
      setError(
        getApiErrorMessage(err, "Could not update the withdrawal request."),
      );
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  async function markPaid() {
    if (!tuple) return;
    setBusy(true);
    setError(null);
    try {
      await confirmManualPayoutPaid(row._id, txHash, tuple);
      onDone(`Marked ${tuple.amount} ${tuple.currency} to ${who} as paid.`);
    } catch (err) {
      setError(markPaidErrorMessage(err));
      // A refused confirm unticks the box, so a retry is ticked again.
      setVerified(false);
    } finally {
      setBusy(false);
    }
  }

  const links = buildWithdrawRowActions({
    status: row.status,
    userId: row.user_id?._id,
    onOpen: () => {},
  }).filter((action) => "href" in action && action.href);

  // ── The decision (bank, Pending or Awaiting details) ─────────────────────
  const slipReady = Boolean(slip) || Boolean(storedSlip);
  const reasonsChanged = !sameReasons(askReasons, storedReasons);
  let primaryLabel = "";
  let primaryReady = false;
  let hint = "";
  if (choice === "approve") {
    primaryLabel = "Approve withdrawal";
    primaryReady = slipReady && !awaiting;
    hint = slipReady
      ? "You will confirm the amount and account next."
      : "Attach the payment slip to approve.";
  } else if (choice === "reject") {
    primaryLabel = "Reject withdrawal";
    primaryReady = reason.trim().length > 0;
    hint = primaryReady ? "" : "Add a reason to reject.";
  } else {
    primaryLabel = awaiting ? "Update what to fix" : "Ask member to update";
    primaryReady = askReasons.length > 0 && (!awaiting || reasonsChanged);
    hint =
      askReasons.length === 0
        ? "Tick at least one thing to fix."
        : awaiting && !reasonsChanged
          ? "Already waiting for the member. Change what to fix, or pick another status."
          : "";
  }

  const onPrimary = () => {
    if (!primaryReady || busy) return;
    if (choice === "approve") {
      setConfirming(true);
      return;
    }
    if (choice === "reject") {
      void run(
        { status: "rejected", reason },
        `Rejected the request from ${who}.`,
      );
      return;
    }
    void run(
      {
        status: "awaiting_payout_details",
        reasons: askReasons,
        note: askNote,
      },
      awaiting
        ? `Updated what ${who} must fix.`
        : `Asked ${who} to update their payout details.`,
    );
  };

  const options: StatusOption<Choice>[] = [
    {
      key: "approve",
      label: "Approve",
      help: awaiting
        ? "Unavailable until the member updates their details."
        : "The money has been sent. Attach the payment slip.",
      disabled: awaiting,
    },
    {
      key: "reject",
      label: "Reject",
      help: "Refuse the request. A reason is required.",
      disabled: false,
    },
    {
      key: "ask",
      label: "Ask member to update details",
      help: awaiting
        ? "Already asked. Change what the member must fix."
        : "The payout account is wrong. The member fixes it.",
      disabled: false,
    },
  ];

  // The confirm step only stands while Approve still can: a refetch that
  // turns the row into Awaiting details, or a removed slip, drops it.
  const confirmOpen = confirming && choice === "approve" && primaryReady;

  let footer: ReactNode = null;
  if (deciding && confirmOpen) {
    footer = (
      <>
        <ConfirmNote
          text={`Approve ${amounts.transfer} to ${row.bank_name?.trim() || "the bank"} · ${row.account_number?.trim() || "—"}?`}
        />
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={PANEL_SECONDARY}
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Back
          </button>
          <button
            type="button"
            className={PANEL_PRIMARY}
            disabled={busy}
            onClick={() =>
              void run(
                { status: "approved", slip },
                `Approved ${amounts.transfer} to ${who}.`,
              )
            }
          >
            Yes, approve
          </button>
        </div>
      </>
    );
  } else if (deciding) {
    footer = (
      <>
        {error ? <ErrorText>{error}</ErrorText> : null}
        {hint ? (
          <span className="text-ggc-caption text-ggc-ink-muted">{hint}</span>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={PANEL_SECONDARY}
            disabled={busy}
            onClick={onClose}
          >
            Close
          </button>
          <button
            type="button"
            className={PANEL_PRIMARY}
            disabled={!primaryReady || busy}
            onClick={onPrimary}
          >
            {primaryLabel}
          </button>
        </div>
      </>
    );
  } else if (returning) {
    const ready =
      Boolean(returnReason.trim()) &&
      Boolean(returnEvidence) &&
      returnReasons.length > 0;
    footer = (
      <>
        {error ? <ErrorText>{error}</ErrorText> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={PANEL_SECONDARY}
            disabled={busy}
            onClick={() => {
              setReturning(false);
              setError(null);
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className={PANEL_PRIMARY}
            disabled={!ready || busy}
            onClick={() => {
              if (!returnEvidence) return;
              void run(
                {
                  status: "returned",
                  reason: returnReason,
                  evidence: returnEvidence,
                  reasons: returnReasons,
                  note: returnNote,
                },
                "Recorded the returned transfer. The member's balance is restored.",
              );
            }}
          >
            Record returned transfer
          </button>
        </div>
      </>
    );
  } else {
    footer = (
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={PANEL_SECONDARY} onClick={onClose}>
          Close
        </button>
      </div>
    );
  }

  const title = isOpenRequest(status)
    ? "Review withdrawal"
    : "Withdrawal record";
  const subtitle = !isOpenRequest(status)
    ? "This request has already been handled. Shown here as a record of the decision."
    : !bank
      ? "Send the crypto payout outside the admin, then record the transaction hash here."
      : "Check the amount and the account, transfer the money, then record your decision.";

  return (
    <DetailPanel
      open
      density="roomy"
      title={title}
      status={<StatusPill dot {...withdrawBoardPill(status)} />}
      meta={
        <>
          <span className="text-ggc-body text-ggc-ink-muted [overflow-wrap:anywhere]">
            {[name, row.user_id?.email?.trim()].filter(Boolean).join(" · ")}
          </span>
          {links.length ? (
            <span className="flex flex-wrap gap-3">
              {links.map((link) =>
                "href" in link && link.href ? (
                  <Link
                    key={link.key}
                    href={link.href}
                    className="text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus font-medium underline focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    {link.label}
                  </Link>
                ) : null,
              )}
            </span>
          ) : null}
        </>
      }
      onClose={onClose}
      closeLabel="Close withdrawal"
      recordId={row._id}
      footer={footer}
    >
      <p className="text-ggc-body text-ggc-ink-muted m-0">{subtitle}</p>

      {expiry ? <ExpiryNote expiry={expiry} /> : null}

      <AmountBox amounts={amounts} breakdown={bank} />

      {bank ? <PayToList lines={payToLines(row)} /> : null}

      {deciding ? (
        <>
          <StatusChoices
            name={`withdraw-decision-${row._id}`}
            help={
              awaiting
                ? "Reject to decline, or change what the member must fix."
                : "Approve once the money is sent, reject to decline, or ask the member to fix their bank details."
            }
            options={options}
            value={choice}
            locked={busy || confirmOpen}
            onPick={(key) => {
              setChoice(key);
              setConfirming(false);
              setError(null);
            }}
          />

          {choice === "approve" ? (
            <SlipField
              slip={slip}
              slipUrl={slipUrl}
              storedSlipUrl={storedSlip ? pathImage(storedSlip) : null}
              disabled={busy || confirmOpen}
              onAttach={setSlip}
              onRemove={() => {
                setSlip(null);
                setConfirming(false);
              }}
            />
          ) : null}

          {choice === "reject" ? (
            <RejectReason value={reason} disabled={busy} onChange={setReason} />
          ) : null}

          {choice === "ask" ? (
            <AskFields
              reasons={askReasons}
              note={askNote}
              disabled={busy}
              onReasons={setAskReasons}
              onNote={setAskNote}
            />
          ) : null}
        </>
      ) : null}

      {canDecide === false && bank && isOpenRequest(status) ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Your role can view this request but not decide it.
        </p>
      ) : null}

      {!bank && isOpenRequest(status) ? (
        <CryptoPayoutBox
          token={String(row.currency ?? "").trim()}
          chain={String(row.chain ?? "")
            .trim()
            .toUpperCase()}
          wallet={String(row.address ?? "").trim()}
          amount={amounts.transfer}
        >
          {manualPending && !tuple ? (
            <ErrorText>
              This manual payout is missing a valid chain, currency, amount, or
              recipient. It cannot be marked paid; escalate it for review.
            </ErrorText>
          ) : null}
          {manualDue && tuple && !paying ? (
            <button
              type="button"
              className={`${PANEL_PRIMARY} self-start`}
              onClick={() => {
                setPaying(true);
                setError(null);
              }}
            >
              Mark as paid
            </button>
          ) : null}
          {manualDue && tuple && paying ? (
            <TxHashStep
              label={`Tx hash of the ${tuple.currency} payout on ${tuple.chain}`}
              tuple={`${tuple.chain} · ${amounts.transfer} · ${tuple.recipient}`}
              txHash={txHash}
              txError={
                txHash.trim() && !isValidTxHash(txHash)
                  ? "0x followed by 64 hex characters"
                  : null
              }
              verified={verified}
              ready={isValidTxHash(txHash) && verified}
              disabled={busy}
              onTxHash={(next) => {
                setTxHash(next);
                setVerified(false);
              }}
              onVerified={setVerified}
              onConfirm={() => void markPaid()}
              onCancel={() => {
                setPaying(false);
                setTxHash("");
                setVerified(false);
                setError(null);
              }}
            />
          ) : null}
          {manualDue && error ? <ErrorText>{error}</ErrorText> : null}
          {manualPending && tuple && !canMarkPaid ? (
            <span className="text-ggc-caption text-ggc-ink-muted">
              Your role can view this payout but not mark it paid.
            </span>
          ) : null}
        </CryptoPayoutBox>
      ) : null}

      {!isOpenRequest(status) ? (
        <div className="flex flex-col gap-3">
          {bank && settled ? (
            <>
              <RecordLabel>Payment slip</RecordLabel>
              {storedSlip ? (
                <RecordPhoto src={pathImage(storedSlip)} alt="Payment slip" />
              ) : (
                <span className="text-ggc-ink-muted">
                  No payment slip attached.
                </span>
              )}
            </>
          ) : null}
          {!bank && settled ? (
            <>
              <RecordLabel>Transaction hash</RecordLabel>
              <span className="font-ggc-mono text-ggc-id-body text-ggc-ink [overflow-wrap:anywhere]">
                {String(row.tx_hash ?? "").trim() || EMPTY_VALUE}
              </span>
            </>
          ) : null}
          {status === "rejected" ? (
            <>
              <RecordLabel>Reason for rejection</RecordLabel>
              {/* design-ok: #FDEDE6 is the board's Rejected fill, as on its pill. */}
              <div className="rounded-ggc-lg dark:bg-ggc-danger-soft bg-[#FDEDE6] px-3.5 py-3 [overflow-wrap:anywhere] whitespace-pre-wrap">
                {row.rejection_reason?.trim() || "No reason recorded."}
              </div>
            </>
          ) : null}
          {status === "returned" ? (
            <>
              <RecordNote>
                Returned by the bank. The full amount, fee included, is back in
                the member&apos;s balance.
              </RecordNote>
              <RecordLabel>Reason for the return (admin only)</RecordLabel>
              <div className="rounded-ggc-lg border-ggc-line border px-3.5 py-3 [overflow-wrap:anywhere] whitespace-pre-wrap">
                {row.return_reason?.trim() || "No reason recorded."}
              </div>
              <RecordLabel>Return evidence</RecordLabel>
              {row.return_evidence_file?.trim() ? (
                <RecordPhoto
                  src={pathImage(row.return_evidence_file.trim())}
                  alt="Return evidence"
                  wide
                />
              ) : (
                <span className="text-ggc-ink-muted">
                  No evidence attached.
                </span>
              )}
              <RecordLabel>Member bank details</RecordLabel>
              <span className="text-ggc-ink-muted">
                {row.return_fixed_at
                  ? "The member has updated their bank details."
                  : "Waiting for the member to update their bank details."}
              </span>
            </>
          ) : null}
          {status === "expired" ? (
            <>
              <RecordNote>
                {`${expiredLead} The member didn't update their bank details within 15 days, so the full amount, fee included, went back to their balance.`}
              </RecordNote>
              <RecordLabel>What the member was asked to fix</RecordLabel>
              <span className="text-ggc-ink-muted">
                {`${correctionFieldsText(row.payout_correction_fields)} · asked on ${expired?.askedAt ?? EMPTY_VALUE}`}
              </span>
            </>
          ) : null}
          {canRecordReturn && !returning ? (
            <>
              <button
                type="button"
                className={PANEL_RETURNED}
                onClick={() => {
                  setReturning(true);
                  setError(null);
                }}
              >
                Transfer returned
              </button>
              <span className="text-ggc-caption text-ggc-ink-muted">
                Use only when the bank sent this payout back. The full amount,
                fee included, goes back to the member&apos;s balance.
              </span>
            </>
          ) : null}
        </div>
      ) : null}

      {canRecordReturn && returning ? (
        <div className="flex flex-col gap-3">
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            The member gets the full amount back, fee included, and any fee
            coupon or GoGoPass waiver is restored. They are asked to fix their
            payout details before withdrawing again.
          </p>
          <FormField
            as="textarea"
            label="Reason for the return"
            rows={3}
            maxLength={500}
            value={returnReason}
            disabled={busy}
            onChange={(event) => setReturnReason(event.target.value)}
            placeholder="e.g. KBank returned it: account closed."
            help="Admin only. The member is told what to fix, not why."
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor={`withdraw-return-evidence-${row._id}`}
              className="text-ggc-body text-ggc-ink font-bold"
            >
              Bank evidence
            </label>
            <input
              id={`withdraw-return-evidence-${row._id}`}
              type="file"
              accept="image/*"
              disabled={busy}
              onChange={(event) =>
                setReturnEvidence(event.target.files?.[0] ?? null)
              }
              className={FILE_INPUT}
            />
          </div>
          <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            <legend className="text-ggc-body text-ggc-ink p-0 font-bold">
              What the member must fix
            </legend>
            <FixBoxes
              value={returnReasons}
              disabled={busy}
              onChange={setReturnReasons}
            />
          </fieldset>
          <FormField
            as="textarea"
            label="Note to member"
            optional
            rows={2}
            maxLength={500}
            value={returnNote}
            disabled={busy}
            onChange={(event) => setReturnNote(event.target.value)}
            placeholder="e.g. Please add an account in your own name."
          />
        </div>
      ) : null}
    </DetailPanel>
  );
}
