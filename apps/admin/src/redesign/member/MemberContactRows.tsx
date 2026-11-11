"use client";

import { useRef, useState, type Dispatch, type SetStateAction } from "react";

import {
  sendWithdrawUserContactOtp,
  verifyWithdrawUserContactOtp,
} from "@/lib/api/withdrawUserContactApi";
import {
  MAX_WITHDRAW_CONTACT_ROWS,
  contactRowVerified,
  createContactRow,
  ensureUserContactRows,
  mergeContactValue,
  rowNeedsOtp,
  type UserContactRow,
  type WithdrawUserEditDraft,
} from "@/lib/withdrawUserContactState";

import Button from "../ui/Button";
import ErrorLine from "../ui/ErrorLine";
import StatusPill from "../ui/StatusPill";

import { FORM_CONTROL, FORM_CONTROL_FIXED } from "./MemberDrill";

type Kind = "email" | "mobile";

const COPY: Record<
  Kind,
  { title: string; row: string; hint: string; add: string; note: string }
> = {
  email: {
    title: "Email addresses",
    row: "Email address",
    hint: `Up to ${MAX_WITHDRAW_CONTACT_ROWS} · empty rows ignored · new emails need OTP`,
    add: "+ Add email",
    note: "Send a code to this address, then enter it to verify.",
  },
  mobile: {
    title: "Phone numbers",
    row: "Phone number",
    hint: `Up to ${MAX_WITHDRAW_CONTACT_ROWS} · empty rows ignored · new numbers need OTP`,
    add: "+ Add phone",
    note: "Send a code to this number, then enter it to verify.",
  },
};

// control-ok: the board's 36px row buttons, 12px each side.
const ROW_BUTTON =
  "inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-ggc-md border px-3 font-ggc text-ggc-body font-medium disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";
// design-ok: #F3C2AE is the board's danger line on Remove; dark mixes the
// danger ink into the button instead of keeping the light pastel (#5705).
const REMOVE = `${ROW_BUTTON} border-[#F3C2AE] dark:border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-surface))] bg-ggc-surface text-ggc-danger`;
const SEND = `${ROW_BUTTON} border-ggc-accent bg-ggc-surface text-ggc-accent`;
const VERIFY = `${ROW_BUTTON} border-ggc-accent bg-ggc-accent text-ggc-on-accent`;

const rowsKey = (kind: Kind) =>
  kind === "email" ? ("emailRows" as const) : ("mobileRows" as const);

/**
 * The board's email or phone editor (isEditRows): a row per contact with its
 * Verified or Unverified pill and Remove; a changed contact gets Send OTP,
 * the code and Verify. The same rules as the classic page's editor.
 */
export default function MemberContactRows({
  kind,
  userId,
  draft,
  setDraft,
  initial,
  channelVerified,
  showMockOtpHint,
  listHref,
}: {
  kind: Kind;
  userId: string;
  draft: WithdrawUserEditDraft;
  setDraft: Dispatch<SetStateAction<WithdrawUserEditDraft>>;
  initial: ReadonlySet<string>;
  /** Whether this channel was verified on the record when editing began. */
  channelVerified: boolean;
  showMockOtpHint: boolean;
  /** Where Back to the list goes when a code request cannot find the member. */
  listHref?: string;
}) {
  const copy = COPY[kind];
  const key = rowsKey(kind);
  const rows = ensureUserContactRows(draft[key]);
  const valueRefs = useRef<Array<HTMLInputElement | null>>([]);
  const codeRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [otpFailure, setOtpFailure] = useState<{
    error: unknown;
    action: "send" | "verify";
    index: number;
  } | null>(null);

  const patchRow = (index: number, patch: Partial<UserContactRow>) =>
    setDraft((d) => ({
      ...d,
      [key]: ensureUserContactRows(d[key]).map((row, j) =>
        j === index ? { ...row, ...patch } : row,
      ),
    }));

  function replayOtp() {
    if (!otpFailure) return;
    const row = rows[otpFailure.index];
    if (!row) return;
    if (otpFailure.action === "send") void send(otpFailure.index, row);
    else void verify(otpFailure.index, row);
  }

  async function send(index: number, row: UserContactRow) {
    setOtpFailure(null);
    patchRow(index, { otpBusy: "sending", contactMsg: null });
    try {
      const body = await sendWithdrawUserContactOtp({
        userId,
        channel: kind,
        target: row.value.trim(),
      });
      patchRow(index, {
        otpBusy: "idle",
        contactMsg:
          showMockOtpHint && body.demoCode
            ? `Code sent. Enter OTP: ${body.demoCode} (mock)`
            : (body.message ?? "OTP sent"),
      });
    } catch (error) {
      patchRow(index, { otpBusy: "idle" });
      setOtpFailure({ error, action: "send", index });
    }
  }

  async function verify(index: number, row: UserContactRow) {
    if (!row.otpInput.trim()) {
      setOtpFailure(null);
      patchRow(index, { contactMsg: "Enter the code first." });
      return;
    }
    setOtpFailure(null);
    patchRow(index, { otpBusy: "verifying", contactMsg: null });
    try {
      await verifyWithdrawUserContactOtp({
        userId,
        channel: kind,
        target: row.value.trim(),
        otp: row.otpInput.trim(),
      });
      patchRow(index, {
        otpVerified: true,
        otpInput: "",
        otpBusy: "idle",
        contactMsg: "Verified",
      });
    } catch (error) {
      patchRow(index, { otpBusy: "idle" });
      setOtpFailure({ error, action: "verify", index });
    }
  }

  return (
    <div
      data-edit-rows
      className="border-ggc-line rounded-ggc-xl flex flex-col gap-2.5 border p-4"
    >
      <div className="flex flex-wrap justify-between gap-2">
        <span className="text-ggc-body text-ggc-ink font-bold">
          {copy.title}
        </span>
        <span className="text-ggc-caption text-ggc-ink-faint leading-5">
          {copy.hint}
        </span>
      </div>
      {rows.map((row, index) => {
        const value = row.value.trim();
        const needsOtp = rowNeedsOtp(row, initial, kind);
        const verified = contactRowVerified(
          row,
          initial,
          kind,
          channelVerified,
        );
        return (
          <div
            key={row.clientId}
            className="border-ggc-line rounded-ggc-lg flex flex-col gap-2 border p-2.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={(node) => {
                  valueRefs.current[index] = node;
                }}
                type={kind === "email" ? "email" : "tel"}
                autoComplete={kind === "email" ? "email" : "tel"}
                aria-label={`${copy.row} ${index + 1}`}
                value={row.value}
                onChange={(event) =>
                  setDraft((d) => ({
                    ...d,
                    [key]: ensureUserContactRows(d[key]).map((r, j) =>
                      j === index
                        ? mergeContactValue(
                            r,
                            event.target.value,
                            initial,
                            kind,
                          )
                        : r,
                    ),
                  }))
                }
                className={`${FORM_CONTROL} flex-[1_1_240px] px-3`}
              />
              {value ? (
                verified ? (
                  <StatusPill status="Verified" />
                ) : (
                  <StatusPill label="Unverified" tone="neutral" />
                )
              ) : null}
              <button
                type="button"
                onClick={() =>
                  setDraft((d) => {
                    const next = ensureUserContactRows(d[key]).filter(
                      (_, j) => j !== index,
                    );
                    return {
                      ...d,
                      [key]: next.length ? next : [createContactRow("")],
                    };
                  })
                }
                className={REMOVE}
              >
                Remove
              </button>
            </div>
            {needsOtp ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={row.otpBusy !== "idle"}
                  onClick={() => void send(index, row)}
                  className={SEND}
                >
                  {row.otpBusy === "sending" ? "Sending…" : "Send OTP"}
                </button>
                <input
                  ref={(node) => {
                    codeRefs.current[index] = node;
                  }}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  aria-label="One-time code"
                  placeholder="OTP"
                  value={row.otpInput}
                  onChange={(event) =>
                    patchRow(index, { otpInput: event.target.value })
                  }
                  className={`${FORM_CONTROL_FIXED} w-28 px-2.5`}
                />
                <button
                  type="button"
                  disabled={row.otpBusy !== "idle"}
                  onClick={() => void verify(index, row)}
                  className={VERIFY}
                >
                  {row.otpBusy === "verifying" ? "Verifying…" : "Verify"}
                </button>
                <span
                  role="status"
                  className="text-ggc-caption text-ggc-ink-faint"
                >
                  {row.contactMsg ?? copy.note}
                </span>
              </div>
            ) : null}
          </div>
        );
      })}
      <Button
        variant="textStrong"
        className="self-start"
        disabled={rows.length >= MAX_WITHDRAW_CONTACT_ROWS}
        onClick={() =>
          setDraft((d) => ({
            ...d,
            [key]: [...ensureUserContactRows(d[key]), createContactRow("")],
          }))
        }
      >
        {copy.add}
      </Button>
      <ErrorLine
        error={otpFailure?.error ?? null}
        op="write"
        about={
          otpFailure?.action === "verify"
            ? kind === "email"
              ? "Could not verify this email."
              : "Could not verify this phone."
            : kind === "email"
              ? "Could not send a code to this email."
              : "Could not send a code to this phone."
        }
        fields={{ target: copy.row, otp: "One-time code" }}
        onFixField={(field) => {
          const index = otpFailure?.index ?? 0;
          if (field === "otp") codeRefs.current[index]?.focus();
          else valueRefs.current[index]?.focus();
        }}
        onRetry={otpFailure ? replayOtp : undefined}
        onReload={otpFailure ? replayOtp : undefined}
        listHref={listHref}
      />
    </div>
  );
}
