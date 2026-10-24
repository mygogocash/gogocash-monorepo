"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { buildWithdrawRowActions } from "@/components/withdraw/withdrawRowActions";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { isValidTxHash } from "@/lib/formValidation";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { DataWithdrawsList } from "@/types/api";
import { pathImage } from "@/utils/helper";

import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import { CopyButton } from "../ui/IdCopy";
import KeyValueList, { type KeyValueItem } from "../ui/KeyValueList";
import ProofPhoto from "../ui/ProofPhoto";
import StatusPill from "../ui/StatusPill";
import TickConfirm from "../ui/TickConfirm";
import {
  confirmManualPayoutPaid,
  FIX_REASONS,
  markPaidErrorMessage,
  reasonsFromFields,
  submitWithdrawDecision,
  type FixReasonKey,
  type WithdrawDecision,
} from "./withdrawActions";
import {
  amountLines,
  canonicalStatus,
  correctionFieldsText,
  isBankTransfer,
  isManualPayoutDue,
  isOpenRequest,
  manualPayoutTuple,
  memberName,
  payToLines,
  withdrawPill,
} from "./withdrawModel";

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

const BOX = "rounded-ggc-xl border-ggc-line border px-4 py-3";
const CHECKBOX =
  "accent-ggc-accent mt-px size-4.5 shrink-0 cursor-pointer disabled:cursor-not-allowed";
const FILE_INPUT =
  "font-ggc text-ggc-body text-ggc-ink-muted file:rounded-ggc-md file:border-ggc-line file:bg-ggc-surface-raised file:text-ggc-ink file:font-ggc file:mr-3 file:border file:border-solid file:px-3 file:py-1.5 file:font-medium";

function ErrorText({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-ggc-caption text-ggc-danger m-0">
      {children}
    </p>
  );
}

function ReasonChecks({
  legend,
  help,
  value,
  onChange,
  disabled,
}: {
  legend: string;
  help?: string;
  value: readonly FixReasonKey[];
  onChange: (next: FixReasonKey[]) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="text-ggc-body text-ggc-ink mb-1 p-0 font-medium">
        {legend}
      </legend>
      {help ? (
        <span className="text-ggc-caption text-ggc-ink-muted">{help}</span>
      ) : null}
      {FIX_REASONS.map((reason) => {
        const checked = value.includes(reason.key);
        return (
          <label
            key={reason.key}
            className="text-ggc-body text-ggc-ink flex cursor-pointer items-start gap-2.5"
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={() =>
                onChange(
                  checked
                    ? value.filter((key) => key !== reason.key)
                    : [...value, reason.key],
                )
              }
              className={CHECKBOX}
            />
            {reason.label}
          </label>
        );
      })}
    </fieldset>
  );
}

function sameReasons(a: readonly FixReasonKey[], b: readonly FixReasonKey[]) {
  return [...a].sort().join(",") === [...b].sort().join(",");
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
  const status = canonicalStatus(row.status);
  const awaiting = status === "awaiting_payout_details";
  const bank = isBankTransfer(row);
  const deciding = canDecide && bank && isOpenRequest(status);
  const amounts = amountLines(row);
  const name = memberName(row);
  const storedSlip = String(row.slip_file ?? "").trim();
  const storedReasons = reasonsFromFields(row.payout_correction_fields);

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
    "account",
  ]);
  const [returnNote, setReturnNote] = useState("");

  // Mark as paid (manual crypto).
  const manualDue = canMarkPaid && isManualPayoutDue(row);
  const tuple = manualPayoutTuple(row);
  const [paying, setPaying] = useState(false);
  const [txHash, setTxHash] = useState("");
  const [payAttempt, setPayAttempt] = useState(0);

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
      onDone(`Marked ${tuple.amount} ${tuple.currency} to ${name} as paid.`);
    } catch (err) {
      setError(markPaidErrorMessage(err));
      // A refused confirm unticks the box, so a retry is ticked again.
      setPayAttempt((attempt) => attempt + 1);
    } finally {
      setBusy(false);
    }
  }

  const links = buildWithdrawRowActions({
    status: row.status,
    userId: row.user_id?._id,
    onOpen: () => {},
  }).filter((action) => "href" in action && action.href);

  const payTo: KeyValueItem[] = payToLines(row).map((line) => ({
    label: line.label,
    value: line.value,
    mono: line.mono,
    copy:
      line.value && line.value !== "—"
        ? { text: line.value, label: line.copyLabel }
        : undefined,
  }));
  const txOnRecord = String(row.tx_hash ?? "").trim();
  if (!bank && txOnRecord) {
    payTo.push({
      label: "Transaction hash",
      value: txOnRecord,
      mono: true,
      copy: { text: txOnRecord, label: "Copy transaction hash" },
    });
  }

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
          ? "Already waiting for the member. Change what to fix, or reject."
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
        `Rejected the request from ${name}.`,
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
        ? `Updated what ${name} must fix.`
        : `Asked ${name} to update their payout details.`,
    );
  };

  const options: {
    key: Choice;
    label: string;
    help: string;
    disabled: boolean;
  }[] = [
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
        <div role="alert" className="flex flex-col gap-0.5">
          <span className="text-ggc-body text-ggc-ink font-bold">
            {`Approve ${amounts.transfer} to ${row.bank_name?.trim() || "the bank"} · ${row.account_number?.trim() || "—"}?`}
          </span>
          <span className="text-ggc-caption text-ggc-ink-muted">
            Check the slip matches this amount and account.
          </span>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Back
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              void run(
                { status: "approved", slip },
                `Approved ${amounts.transfer} to ${name}.`,
              )
            }
          >
            Yes, approve
          </Button>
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
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Close
          </Button>
          <Button disabled={!primaryReady || busy} onClick={onPrimary}>
            {primaryLabel}
          </Button>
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
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setReturning(false);
              setError(null);
            }}
          >
            Cancel
          </Button>
          <Button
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
          </Button>
        </div>
      </>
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
      title={title}
      status={<StatusPill {...withdrawPill(row.status)} />}
      filedAt={row.createdAt}
      onClose={onClose}
      closeLabel="Close withdrawal"
      recordId={row._id}
      footer={footer}
    >
      <div className="flex flex-col gap-1">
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
                  className="text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus font-medium focus-visible:outline-2 focus-visible:outline-offset-2"
                >
                  {link.label}
                </Link>
              ) : null,
            )}
          </span>
        ) : null}
      </div>

      <p className="text-ggc-body text-ggc-ink-muted m-0">{subtitle}</p>

      {awaiting ? (
        <KeyValueList
          title="What the member must fix"
          labelWidth={140}
          parts={[
            {
              items: [
                {
                  label: "Fields",
                  value: correctionFieldsText(row.payout_correction_fields),
                },
                {
                  label: "Note to member",
                  value: row.payout_correction_note?.trim() || "—",
                  tone: row.payout_correction_note?.trim()
                    ? undefined
                    : "muted",
                },
                {
                  label: "Asked on",
                  value: row.payout_correction_requested_at
                    ? formatDateTimeLine(row.payout_correction_requested_at)
                    : "—",
                },
              ],
            },
          ]}
        />
      ) : null}

      {/* The amount box (design AmountA, "receipt"). */}
      <div className="rounded-ggc-xl bg-ggc-subtle flex flex-col gap-3 px-4 py-3.5">
        {bank ? (
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3">
              <span className="text-ggc-body text-ggc-ink-muted">
                Wallet deducted
              </span>
              <span className="text-ggc-body text-ggc-ink text-right tabular-nums">
                {amounts.deducted}
              </span>
              <span className="text-ggc-caption text-ggc-ink-faint col-span-2">
                {amounts.deductedFrom}
              </span>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3">
              <span className="text-ggc-body text-ggc-ink-muted">
                Withdraw fee
              </span>
              <span className="text-ggc-body text-ggc-danger text-right tabular-nums">
                {amounts.fee}
              </span>
              {amounts.feeWorking ? (
                <span className="text-ggc-caption text-ggc-ink-faint col-span-2">
                  {amounts.feeWorking}
                </span>
              ) : null}
            </div>
            <div className="bg-ggc-line h-px" aria-hidden="true" />
          </div>
        ) : null}
        <div className="flex items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ggc-body text-ggc-ink-muted">
              Send to member
            </span>
            <span className="text-ggc-stat-large text-ggc-ink font-bold tabular-nums">
              {amounts.transfer}
            </span>
          </div>
          <CopyButton
            value={amounts.transferCopy}
            label="Copy amount to send"
            size={28}
          />
        </div>
      </div>

      <KeyValueList
        title="Pay to"
        labelWidth={140}
        parts={[{ items: payTo }]}
      />

      {deciding ? (
        <DetailPanelSection title="Decision">
          <fieldset
            aria-label="Decision"
            className="m-0 flex flex-col gap-2 border-0 p-0"
          >
            <span className="text-ggc-caption text-ggc-ink-muted">
              {awaiting
                ? "Reject to decline, or change what the member must fix."
                : "Approve once the money is sent, reject to decline, or ask the member to fix their bank details."}
            </span>
            {options.map((option) => {
              const on = choice === option.key;
              return (
                <label
                  key={option.key}
                  className={`rounded-ggc-xl flex items-start gap-2.5 border px-3.5 py-3 ${
                    on
                      ? "border-ggc-accent bg-ggc-accent-tint"
                      : "border-ggc-line bg-ggc-surface"
                  } ${option.disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
                >
                  <input
                    type="radio"
                    name={`withdraw-decision-${row._id}`}
                    checked={on}
                    disabled={option.disabled || busy || confirmOpen}
                    onChange={() => {
                      setChoice(option.key);
                      setConfirming(false);
                      setError(null);
                    }}
                    className={CHECKBOX}
                  />
                  <span className="flex flex-col gap-0.5">
                    <span
                      className={`text-ggc-body font-medium ${option.disabled ? "text-ggc-ink-disabled" : "text-ggc-ink"}`}
                    >
                      {option.label}
                    </span>
                    <span className="text-ggc-caption text-ggc-ink-muted">
                      {option.help}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {choice === "approve" ? (
            <div className="flex flex-col gap-1.5">
              {slip ? (
                <span className="text-ggc-body text-ggc-ink font-medium">
                  Payment slip
                </span>
              ) : (
                <label
                  htmlFor={`withdraw-slip-${row._id}`}
                  className="text-ggc-body text-ggc-ink font-medium"
                >
                  Payment slip
                </label>
              )}
              {slip && slipUrl ? (
                <div className="flex flex-wrap items-center gap-3">
                  <ProofPhoto
                    photos={[
                      {
                        key: "new-slip",
                        label: "Payment slip",
                        src: slipUrl,
                        fileName: slip.name,
                      },
                    ]}
                  />
                  <Button
                    variant="textDanger"
                    disabled={busy || confirmOpen}
                    onClick={() => {
                      setSlip(null);
                      setConfirming(false);
                    }}
                  >
                    Remove
                  </Button>
                </div>
              ) : storedSlip ? (
                <ProofPhoto
                  photos={[
                    {
                      key: "stored-slip",
                      label: "Payment slip",
                      src: pathImage(storedSlip),
                    },
                  ]}
                />
              ) : null}
              {!slip ? (
                <input
                  id={`withdraw-slip-${row._id}`}
                  type="file"
                  disabled={busy || confirmOpen}
                  onChange={(event) => setSlip(event.target.files?.[0] ?? null)}
                  className={FILE_INPUT}
                />
              ) : null}
              <span className="text-ggc-caption text-ggc-ink-muted">
                {slip
                  ? "Slip attached. You will confirm the amount and account next."
                  : storedSlip
                    ? "Evidence already on file. Attach a new slip only if you need to replace it."
                    : "Required. Attach proof that the payout was sent."}
              </span>
            </div>
          ) : null}

          {choice === "reject" ? (
            <FormField
              as="textarea"
              label="Reason for rejection"
              rows={3}
              maxLength={500}
              value={reason}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              placeholder="e.g. Account name does not match the member's verified name."
              help="Recorded against this request so the team can see why it was refused."
            />
          ) : null}

          {choice === "ask" ? (
            <div className="flex flex-col gap-3">
              <ReasonChecks
                legend="What is wrong"
                help="Check the account in the bank app first. The member re-checks what you tick; you never type their account number."
                value={askReasons}
                onChange={setAskReasons}
                disabled={busy}
              />
              <FormField
                as="textarea"
                label="Note to member"
                optional
                rows={3}
                maxLength={500}
                value={askNote}
                disabled={busy}
                onChange={(event) => setAskNote(event.target.value)}
                placeholder="e.g. The bank shows another name on this account."
              />
            </div>
          ) : null}
        </DetailPanelSection>
      ) : null}

      {canDecide === false && bank && isOpenRequest(status) ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">
          Your role can view this request but not decide it.
        </p>
      ) : null}

      {!bank && isOpenRequest(status) ? (
        <DetailPanelSection title="Manual payout">
          {row.withdraw_mode === "manual" && status === "pending" ? (
            tuple ? (
              <div className={`${BOX} flex flex-col gap-3`}>
                <span className="text-ggc-caption text-ggc-ink-muted">
                  {`${tuple.chain} · send externally, then record the tx hash here`}
                </span>
                <dl className="m-0 grid grid-cols-[140px_minmax(0,1fr)] gap-x-2 gap-y-1">
                  <dt className="text-ggc-body text-ggc-ink-muted">
                    Recipient wallet
                  </dt>
                  <dd className="font-ggc-mono text-ggc-id-body text-ggc-ink m-0 [overflow-wrap:anywhere]">
                    {tuple.recipient}
                  </dd>
                  <dt className="text-ggc-body text-ggc-ink-muted">
                    Amount to send
                  </dt>
                  <dd className="text-ggc-body text-ggc-ink m-0 font-bold tabular-nums">
                    {`${tuple.amount} ${tuple.currency}`}
                  </dd>
                </dl>
                {manualDue && !paying ? (
                  <Button
                    className="w-fit"
                    onClick={() => {
                      setPaying(true);
                      setError(null);
                    }}
                  >
                    Mark as paid
                  </Button>
                ) : null}
                {manualDue && paying ? (
                  <div className="flex flex-col gap-3">
                    <FormField
                      label={`Tx hash of the ${tuple.currency} payout on ${tuple.chain}`}
                      mono
                      value={txHash}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="0x…"
                      onChange={(event) => setTxHash(event.target.value)}
                      state={
                        txHash.trim() && !isValidTxHash(txHash)
                          ? "invalid"
                          : "default"
                      }
                      help={
                        txHash.trim() && !isValidTxHash(txHash)
                          ? "0x followed by 64 hex characters"
                          : undefined
                      }
                    />
                    <TickConfirm
                      mode="unlocks"
                      text={`I verified the exact tuple: ${tuple.chain} · ${tuple.amount} ${tuple.currency} · ${tuple.recipient}.`}
                      actionLabel="Confirm paid"
                      onAction={() => void markPaid()}
                      resetKey={`${txHash.trim()}|${payAttempt}`}
                      disabled={!isValidTxHash(txHash) || busy}
                    />
                    {error ? <ErrorText>{error}</ErrorText> : null}
                    <Button
                      variant="secondary"
                      className="w-fit"
                      disabled={busy}
                      onClick={() => {
                        setPaying(false);
                        setTxHash("");
                        setError(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                ) : null}
                {!canMarkPaid ? (
                  <span className="text-ggc-caption text-ggc-ink-muted">
                    Your role can view this payout but not mark it paid.
                  </span>
                ) : null}
              </div>
            ) : (
              <ErrorText>
                This manual payout is missing a valid chain, currency, amount,
                or recipient. It cannot be marked paid; escalate it for review.
              </ErrorText>
            )
          ) : null}
          <span className="text-ggc-caption text-ggc-ink-muted">
            Approve, reject and ask-for-details are for bank transfers only.
          </span>
        </DetailPanelSection>
      ) : null}

      {/* ── Records ───────────────────────────────────────────────────── */}
      {bank &&
      (status === "approved" || status === "paid" || status === "completed") ? (
        <DetailPanelSection title="Payment slip">
          {storedSlip ? (
            <ProofPhoto
              photos={[
                {
                  key: "slip",
                  label: "Payment slip",
                  src: pathImage(storedSlip),
                },
              ]}
            />
          ) : (
            <p className={`${BOX} text-ggc-ink-muted m-0 border-dashed`}>
              No payment slip attached.
            </p>
          )}
        </DetailPanelSection>
      ) : null}

      {status === "rejected" ? (
        <DetailPanelSection title="Reason for rejection">
          <p
            className={`${BOX} bg-ggc-subtle m-0 [overflow-wrap:anywhere] whitespace-pre-wrap`}
          >
            {row.rejection_reason?.trim() || "No reason recorded."}
          </p>
        </DetailPanelSection>
      ) : null}

      {status === "returned" ? (
        <DetailPanelSection title="Returned by the bank">
          <p className="text-ggc-body text-ggc-ink m-0">
            The full amount, fee included, is back in the member&apos;s balance.
          </p>
          <KeyValueList
            labelWidth={140}
            parts={[
              {
                items: [
                  {
                    label: "Reason (admin only)",
                    value: row.return_reason?.trim() || "No reason recorded.",
                    tone: row.return_reason?.trim() ? undefined : "muted",
                  },
                  {
                    label: "Member bank details",
                    value: row.return_fixed_at
                      ? "The member has updated their bank details."
                      : "Waiting for the member to update their bank details.",
                  },
                ],
              },
            ]}
          />
          <ProofPhoto
            photos={
              row.return_evidence_file?.trim()
                ? [
                    {
                      key: "return-evidence",
                      label: "Return evidence",
                      src: pathImage(row.return_evidence_file.trim()),
                    },
                  ]
                : []
            }
          />
        </DetailPanelSection>
      ) : null}

      {canRecordReturn ? (
        <DetailPanelSection title="Transfer returned">
          {!returning ? (
            <div className="flex flex-col gap-1.5">
              <Button
                variant="secondary"
                className="w-fit"
                onClick={() => {
                  setReturning(true);
                  setError(null);
                }}
              >
                Transfer returned
              </Button>
              <span className="text-ggc-caption text-ggc-ink-muted">
                Use only when the bank sent this payout back. The full amount,
                fee included, goes back to the member&apos;s balance.
              </span>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                The member gets the full amount back, fee included, and any fee
                coupon or GoGoPass waiver is restored. They are asked to fix
                their payout details before withdrawing again.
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
                  className="text-ggc-body text-ggc-ink font-medium"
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
              <ReasonChecks
                legend="What the member must fix"
                value={returnReasons}
                onChange={setReturnReasons}
                disabled={busy}
              />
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
          )}
        </DetailPanelSection>
      ) : null}
    </DetailPanel>
  );
}
