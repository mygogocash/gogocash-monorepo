import { useId, useRef, type ReactNode } from "react";

import { safeMediaSrc } from "@/lib/securityPrimitives";

import { FrameIcon } from "../frame/frameIcons";
import { EMPTY_VALUE } from "../format";
import { CopyButton } from "../ui/IdCopy";
import { FIX_REASONS, type FixReasonKey } from "./withdrawActions";
import type { AmountLines, PayoutExpiry, PayToLine } from "./withdrawModel";

// control-ok: the panel board's 36px buttons.
const PANEL_BUTTON =
  "font-ggc text-ggc-body inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-ggc-md border px-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus disabled:cursor-not-allowed";

/**
 * The panel board's buttons, which differ from the guide's Button card: the
 * action is bold and goes quiet (line fill, faint text) until it can run;
 * Close, Back and Cancel are regular weight.
 */
export const PANEL_PRIMARY = `${PANEL_BUTTON} border-ggc-accent bg-ggc-accent text-ggc-on-accent font-bold disabled:border-ggc-line disabled:bg-ggc-line disabled:text-ggc-ink-faint`;
export const PANEL_SECONDARY = `${PANEL_BUTTON} border-ggc-line bg-ggc-surface-raised text-ggc-ink font-normal disabled:text-ggc-ink-disabled`;
/** Transfer returned: the board's light red outline, bold red word. */
// design-ok: #F3C2AE is the board's light red outline; no token carries it.
// Dark mixes the danger ink into the button instead (#5705).
export const PANEL_RETURNED = `${PANEL_BUTTON} self-start border-[#F3C2AE] dark:border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-surface-raised))] bg-ggc-surface-raised text-ggc-danger font-bold`;

/**
 * The board's text boxes: line-strong border, 10px by 12px inside. The
 * placeholder is `ink-faint`, not the board's #757575 (3.85:1 on the dark
 * field; #5705).
 */
const PANEL_TEXTAREA =
  "font-ggc text-ggc-body text-ggc-ink rounded-ggc-md border-ggc-line-strong bg-ggc-field resize-y border px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ggc-focus placeholder:text-ggc-ink-faint disabled:text-ggc-ink-disabled";

/** The red star after a required field's label. */
function Required() {
  return <span className="text-ggc-danger">*</span>;
}

/**
 * Awaiting details: the countdown to the deadline the expiry job stored, when
 * the member was asked, and their last day to update (#3473, #4356). With no
 * stored deadline it says only when the member was asked.
 */
export function ExpiryNote({ expiry }: { expiry: PayoutExpiry }) {
  const text = [
    expiry.askedAt ? `Asked the member on ${expiry.askedAt}.` : null,
    expiry.lastDay ? `Last day to update: ${expiry.lastDay}.` : null,
  ]
    .filter((line): line is string => line !== null)
    .join(" ");
  return (
    // design-ok: #EAF0FB is the board's Awaiting fill, as on its pill.
    <div className="rounded-ggc-lg dark:bg-ggc-info-soft flex gap-2.5 bg-[#EAF0FB] px-3.5 py-3">
      <FrameIcon
        name="clock"
        size={18}
        className="text-ggc-info mt-px shrink-0"
      />
      <div className="flex flex-col gap-0.5">
        {expiry.countdown ? (
          <span className="text-ggc-info font-bold">{expiry.countdown}</span>
        ) : null}
        {text ? <span className="text-ggc-ink-muted">{text}</span> : null}
      </div>
    </div>
  );
}

export type StatusOption<K extends string> = {
  key: K;
  label: string;
  help: string;
  disabled: boolean;
};

/** The board's Status choices: a card-title legend over bordered radio rows. */
export function StatusChoices<K extends string>({
  name,
  help,
  options,
  value,
  locked,
  onPick,
}: {
  name: string;
  help: string;
  options: readonly StatusOption<K>[];
  value: K;
  /** Every choice is held while the action runs or its confirm is open. */
  locked: boolean;
  onPick: (key: K) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="text-ggc-card-title text-ggc-ink p-0 font-bold">
        Status
      </legend>
      <span className="text-ggc-body text-ggc-ink-muted mb-1">{help}</span>
      {options.map((option) => {
        const on = value === option.key;
        return (
          <label
            key={option.key}
            className={`rounded-ggc-lg flex gap-3 border px-3.5 py-3 ${
              on
                ? // design-ok: #F3FAF7 is the board's picked-choice fill.
                  "border-ggc-accent dark:bg-ggc-accent-tint bg-[#F3FAF7]"
                : "border-ggc-line bg-ggc-surface"
            } ${option.disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer"}`}
          >
            <input
              type="radio"
              name={name}
              checked={on}
              disabled={option.disabled || locked}
              onChange={() => onPick(option.key)}
              className="accent-ggc-accent m-0 mt-0.5 size-4 shrink-0 cursor-[inherit]"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-ggc-body text-ggc-ink font-bold">
                {option.label}
              </span>
              <span className="text-ggc-body text-ggc-ink-muted">
                {option.help}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

/**
 * Approve's Payment slip: the dashed Attach box, then the attached slip's row
 * with Remove. A slip already on the request shows as a row of its own.
 */
export function SlipField({
  slip,
  slipUrl,
  storedSlipUrl,
  disabled,
  onAttach,
  onRemove,
}: {
  slip: File | null;
  slipUrl: string | null;
  storedSlipUrl: string | null;
  disabled: boolean;
  onAttach: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const help = slip
    ? "Slip attached. You will confirm the amount and account next."
    : storedSlipUrl
      ? "Evidence already on file. Attach a new slip only if you need to replace it."
      : "Required — attach proof that the payout was sent.";
  return (
    <div className="flex flex-col gap-2">
      <span className="text-ggc-body text-ggc-ink font-bold">
        Payment slip <Required />
      </span>
      {slip ? (
        <SlipRow
          src={slipUrl}
          name={slip.name}
          action={
            <button
              type="button"
              disabled={disabled}
              onClick={onRemove}
              // control-ok: the board's 32px Remove.
              className="font-ggc text-ggc-control-sm text-ggc-danger rounded-ggc-md disabled:text-ggc-ink-disabled focus-visible:outline-ggc-focus h-8 border-0 bg-transparent px-2.5 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Remove
            </button>
          }
        />
      ) : (
        <>
          {storedSlipUrl ? (
            <SlipRow src={storedSlipUrl} name="Payment slip on file" />
          ) : null}
          <button
            type="button"
            disabled={disabled}
            onClick={() => input.current?.click()}
            className="font-ggc text-ggc-body text-ggc-ink rounded-ggc-lg border-ggc-line-strong bg-ggc-subtle focus-visible:outline-ggc-focus flex cursor-pointer flex-col items-center gap-1.5 border border-dashed p-5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed"
          >
            <FrameIcon name="upload" size={22} className="text-ggc-accent" />
            <span className="font-bold">Attach payment slip</span>
            <span className="text-ggc-ink-muted">
              Image of the bank transfer
            </span>
          </button>
          <input
            ref={input}
            type="file"
            accept="image/*"
            aria-label="Payment slip"
            disabled={disabled}
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) onAttach(file);
            }}
            className="sr-only"
          />
        </>
      )}
      <span className="text-ggc-caption text-ggc-ink-muted">{help}</span>
    </div>
  );
}

function SlipRow({
  src,
  name,
  action,
}: {
  src: string | null;
  name: string;
  action?: ReactNode;
}) {
  const safeSrc = safeMediaSrc(src);
  return (
    <div className="rounded-ggc-lg border-ggc-line flex items-center gap-3 border px-3 py-2.5">
      {safeSrc ? (
        <img
          src={safeSrc}
          alt="Payment slip preview"
          className="rounded-ggc-md border-ggc-line size-12 shrink-0 border object-cover object-top"
        />
      ) : null}
      <span className="min-w-0 flex-auto [overflow-wrap:anywhere]">{name}</span>
      {action}
    </div>
  );
}

/** Reject's reason: a starred label over the box and the board's help line. */
export function RejectReason({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ggc-body text-ggc-ink font-bold">
        <span>Reason for rejection</span> <Required />
      </label>
      <textarea
        id={id}
        rows={3}
        maxLength={500}
        value={value}
        disabled={disabled}
        aria-label="Reason for rejection"
        aria-describedby={`${id}-help`}
        onChange={(event) => onChange(event.target.value)}
        placeholder="e.g. Account name does not match the member's verified name."
        className={PANEL_TEXTAREA}
      />
      <span id={`${id}-help`} className="text-ggc-caption text-ggc-ink-muted">
        Required. Recorded against this request so the team can see why it was
        refused.
      </span>
    </div>
  );
}

/** The board's tick boxes for what the member must fix, one payout field each. */
export function FixBoxes({
  value,
  disabled,
  onChange,
}: {
  value: readonly FixReasonKey[];
  disabled: boolean;
  onChange: (next: FixReasonKey[]) => void;
}) {
  return (
    <>
      {FIX_REASONS.map((reason) => {
        const checked = value.includes(reason.key);
        return (
          <label
            key={reason.key}
            className="text-ggc-body text-ggc-ink flex cursor-pointer items-center gap-2.5"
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
              className="accent-ggc-accent m-0 size-4 shrink-0 cursor-pointer disabled:cursor-not-allowed"
            />
            <span>{reason.label}</span>
          </label>
        );
      })}
    </>
  );
}

/** Ask member to update: What is wrong, the three boxes, then the note. */
export function AskFields({
  reasons,
  note,
  disabled,
  onReasons,
  onNote,
}: {
  reasons: readonly FixReasonKey[];
  note: string;
  disabled: boolean;
  onReasons: (next: FixReasonKey[]) => void;
  onNote: (next: string) => void;
}) {
  const id = useId();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="text-ggc-body text-ggc-ink p-0 font-bold">
        What is wrong <Required />
      </legend>
      <span className="text-ggc-caption text-ggc-ink-muted">
        The member will correct these fields. You never type their account
        number.
      </span>
      <FixBoxes value={reasons} disabled={disabled} onChange={onReasons} />
      <div className="mt-1.5 flex flex-col gap-1.5">
        <label htmlFor={id} className="text-ggc-body text-ggc-ink font-bold">
          Note to member
        </label>
        <textarea
          id={id}
          rows={3}
          maxLength={500}
          value={note}
          disabled={disabled}
          onChange={(event) => onNote(event.target.value)}
          placeholder="e.g. Account number must be digits, not a name."
          className={PANEL_TEXTAREA}
        />
      </div>
    </fieldset>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="text-ggc-caption text-ggc-ink bg-ggc-subtle border-ggc-line rounded-ggc-pill border px-2 py-0.5 font-medium">
      {children}
    </span>
  );
}

/**
 * A crypto payout waiting on the admin (2G): the Manual payout and token
 * chips, the network line, where and how much to send, then the action.
 */
export function CryptoPayoutBox({
  token,
  chain,
  wallet,
  amount,
  children,
}: {
  token: string;
  chain: string;
  wallet: string;
  amount: string;
  /** Mark as paid, its tx hash step, or why it cannot run. */
  children: ReactNode;
}) {
  return (
    <>
      <div className="rounded-ggc-xl border-ggc-line flex flex-col gap-2.5 border p-4">
        <div className="flex flex-wrap gap-1.5">
          <Chip>Manual payout</Chip>
          {token ? <Chip>{token}</Chip> : null}
        </div>
        <span className="text-ggc-ink-muted">
          {`${chain || EMPTY_VALUE} · send externally then record the tx hash here`}
        </span>
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
          <dt className="text-ggc-ink-muted">Recipient wallet</dt>
          {/* data-personal: "Copy for AI" removes it (#5862 P-L5). */}
          <dd
            data-personal=""
            className="font-ggc-mono text-ggc-id-body m-0 [overflow-wrap:anywhere]"
          >
            {wallet || EMPTY_VALUE}
          </dd>
          <dt className="text-ggc-ink-muted">Amount to send</dt>
          <dd className="m-0 font-bold">{amount}</dd>
        </dl>
        {children}
      </div>
      <span className="text-ggc-caption text-ggc-ink-muted">
        Approve, reject and ask-for-details are for bank transfers only.
      </span>
    </>
  );
}

/** Mark as paid, step two: the tx hash, the tuple tick, Confirm paid / Cancel. */
export function TxHashStep({
  label,
  tuple,
  txHash,
  txError,
  verified,
  ready,
  disabled,
  onTxHash,
  onVerified,
  onConfirm,
  onCancel,
}: {
  label: string;
  /** "CELO · 45.00 USDC · 0x7a3f…", ticked as verified. */
  tuple: string;
  txHash: string;
  /** Shown under the box while the hash is not 0x plus 64 hex characters. */
  txError: string | null;
  verified: boolean;
  ready: boolean;
  disabled: boolean;
  onTxHash: (next: string) => void;
  onVerified: (next: boolean) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="font-bold">
          {label}
        </label>
        <input
          id={id}
          type="text"
          value={txHash}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder="0x…"
          aria-invalid={txError ? true : undefined}
          aria-describedby={txError ? `${id}-error` : undefined}
          onChange={(event) => onTxHash(event.target.value)}
          // control-ok: the board's 36px input.
          className="font-ggc-mono text-ggc-id-body text-ggc-ink placeholder:text-ggc-ink-faint rounded-ggc-md border-ggc-line-strong bg-ggc-field focus-visible:outline-ggc-focus h-9 border px-3 focus-visible:outline-2 focus-visible:outline-offset-1"
        />
        {txError ? (
          <span id={`${id}-error`} className="text-ggc-caption text-ggc-danger">
            {txError}
          </span>
        ) : null}
      </div>
      <label className="flex cursor-pointer gap-2.5">
        <input
          type="checkbox"
          checked={verified}
          disabled={disabled}
          onChange={(event) => onVerified(event.target.checked)}
          className="accent-ggc-accent m-0 mt-0.5 size-4 shrink-0 cursor-pointer disabled:cursor-not-allowed"
        />
        <span className="[overflow-wrap:anywhere]">
          {`I verified the exact tuple: ${tuple}.`}
        </span>
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className={PANEL_PRIMARY}
          disabled={!ready || disabled}
          onClick={onConfirm}
        >
          Confirm paid
        </button>
        <button
          type="button"
          className={PANEL_SECONDARY}
          disabled={disabled}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </>
  );
}

/** A record's block title: bold body text, as the board labels each part. */
export function RecordLabel({ children }: { children: ReactNode }) {
  return (
    <span className="text-ggc-body text-ggc-ink font-bold">{children}</span>
  );
}

/** A record's plain note on the subtle fill (returned, expired). */
export function RecordNote({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-ggc-lg bg-ggc-subtle px-3.5 py-3">{children}</div>
  );
}

/**
 * A record's photo, opening the full image in a new tab: the slip at the
 * board's 220px, or `wide` across the panel (the return evidence, 120px tall).
 */
export function RecordPhoto({
  src,
  alt,
  wide = false,
}: {
  src: string;
  alt: string;
  wide?: boolean;
}) {
  const safeSrc = safeMediaSrc(src);
  if (!safeSrc) return null;
  const safeHref = safeMediaSrc(src, { allowData: false });
  const img = (
    <img
      src={safeSrc}
      alt={alt}
      className={`rounded-ggc-lg border-ggc-line block max-w-full border ${
        wide ? "h-[120px] w-full object-cover" : "h-auto w-[220px]"
      }`}
    />
  );
  if (!safeHref) return img;
  return (
    <a
      href={safeHref}
      target="_blank"
      rel="noopener noreferrer"
      className={`focus-visible:outline-ggc-focus focus-visible:outline-2 focus-visible:outline-offset-2 ${wide ? "self-stretch" : "self-start"}`}
    >
      {img}
    </a>
  );
}

/** Approve's last check, in the footer: the amount and account, then Back / Yes. */
export function ConfirmNote({ text }: { text: string }) {
  return (
    <div
      role="alert"
      className="rounded-ggc-lg bg-ggc-warning-soft flex flex-col gap-0.5 px-3 py-2.5"
    >
      <span className="text-ggc-body text-ggc-ink font-bold">{text}</span>
      <span className="text-ggc-caption text-ggc-ink-muted">
        Check the slip matches this amount and account.
      </span>
    </div>
  );
}

function AmountRow({
  label,
  value,
  working,
  danger = false,
}: {
  label: string;
  value: string;
  /** The working line under the row; drawn even when empty. */
  working: ReactNode;
  danger?: boolean;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-0.5">
      <span className="text-ggc-body text-ggc-ink">{label}</span>
      <span
        className={`text-ggc-body text-right font-medium ${danger ? "text-ggc-danger" : "text-ggc-ink"}`}
      >
        {value}
      </span>
      <span className="text-ggc-caption text-ggc-ink-faint col-span-full">
        {working}
      </span>
    </div>
  );
}

/**
 * The fee's working line, its coupon code marked as personal so "Copy for AI"
 * removes it (#5862 P-L5); the line reads the same on screen.
 */
function FeeWorking({ amounts }: { amounts: AmountLines }) {
  const { feeWorking, coupon } = amounts;
  if (!coupon || !feeWorking.endsWith(coupon)) return <>{feeWorking}</>;
  return (
    <>
      {feeWorking.slice(0, feeWorking.length - coupon.length)}
      <span data-personal="">{coupon}</span>
    </>
  );
}

/**
 * The panel board's amount box: what left the member's wallet and the fee
 * (bank transfers only), then the amount to send with its boxed Copy.
 */
export function AmountBox({
  amounts,
  breakdown,
}: {
  amounts: AmountLines;
  breakdown: boolean;
}) {
  return (
    <div className="rounded-ggc-xl bg-ggc-subtle flex flex-col gap-3 p-4">
      {breakdown ? (
        <div className="flex flex-col gap-2.5">
          <AmountRow
            label="Wallet deducted"
            value={amounts.deducted}
            working={amounts.deductedFrom}
          />
          <AmountRow
            label="Withdraw fee"
            value={amounts.fee}
            working={<FeeWorking amounts={amounts} />}
            danger
          />
        </div>
      ) : null}
      <div className="flex items-center gap-3 pt-0.5">
        <div className="flex min-w-0 flex-auto flex-col">
          <span className="text-ggc-caption text-ggc-ink-muted font-bold">
            Send to member
          </span>
          <span className="text-ggc-stat-large text-ggc-ink font-bold">
            {amounts.transfer}
          </span>
        </div>
        <CopyButton
          value={amounts.transferCopy}
          label="Copy amount to send"
          withText
        />
      </div>
    </div>
  );
}

/** The panel board's "Pay to": one bordered list, a copy at each row end. */
export function PayToList({ lines }: { lines: readonly PayToLine[] }) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">Pay to</h3>
      <div className="rounded-ggc-lg border-ggc-line bg-ggc-surface flex flex-col gap-0.5 border py-2 pr-1 pl-3.5">
        {lines.map((line) => (
          <div
            key={line.label}
            className="grid grid-cols-[140px_minmax(0,1fr)_auto] items-center gap-2 py-0.5"
          >
            <span className="text-ggc-body text-ggc-ink-muted">
              {line.label}
            </span>
            <span
              data-personal={line.personal ? "" : undefined}
              className={`text-ggc-ink min-w-0 [overflow-wrap:anywhere] ${line.mono ? "font-ggc-mono text-ggc-id-body" : "text-ggc-body"}`}
            >
              {line.value}
            </span>
            {line.value && line.value !== EMPTY_VALUE ? (
              <CopyButton value={line.value} label={line.copyLabel} size={28} />
            ) : (
              // As wide as the copy button: 28px, 44px below 768px (#5707).
              <span className="w-7 max-md:w-11" aria-hidden="true" />
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
