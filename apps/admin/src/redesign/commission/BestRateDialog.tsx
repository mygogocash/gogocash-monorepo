"use client";

import {
  useEffect,
  useId,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import Button from "../ui/Button";
import SideBySideCompare from "../ui/SideBySideCompare";
import {
  formatCap,
  formatRatePercent,
  membersGetAfterFee,
  partnerRatesLine,
  valuesDiffer,
} from "./commissionModel";
import type { BestRateResponse, CommissionProgramRow } from "./commissionApi";

export type BestRateDialogProps = {
  open: boolean;
  program: CommissionProgramRow;
  best: BestRateResponse;
  feePercent: number | null;
  linkDraft: string;
  busy?: boolean;
  error?: string | null;
  canSave: boolean;
  onLinkChange: (value: string) => void;
  onSave: () => void;
  onClose: () => void;
};

const FOCUSABLE = "textarea, input, button, a[href]";
const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/**
 * Board 1B: best rate fetched. Now against what the partner says, changes in
 * bold, what members get after the fee, and Save link. Wide enough for
 * SideBySideCompare (not the 440px side panel).
 */
export default function BestRateDialog(props: BestRateDialogProps) {
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );
  if (!props.open || !mounted) return null;
  return createPortal(<OpenBestRateDialog {...props} />, document.body);
}

function OpenBestRateDialog({
  program,
  best,
  feePercent,
  linkDraft,
  busy = false,
  error,
  canSave,
  onLinkChange,
  onSave,
  onClose,
}: BestRateDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialogRef.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) {
        opener.focus();
      }
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!busy) onClose();
    }
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onClose]);

  function onTrapKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== "Tab") return;
    const nodes = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [],
    ).filter((node) => !(node as HTMLButtonElement).disabled);
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const onDialog = document.activeElement === dialogRef.current;
    if (event.shiftKey && (onDialog || document.activeElement === first)) {
      event.preventDefault();
      last.focus();
    } else if (
      !event.shiftKey &&
      (onDialog || document.activeElement === last)
    ) {
      event.preventDefault();
      first.focus();
    }
  }

  const nowRate = formatRatePercent(program.adminCommission);
  const partnerRate = formatRatePercent(best.bestRatePercent);
  const nowPartnerCap = formatCap(
    program.partnerMaxCap ?? null,
    program.currency,
  );
  const partnerCap = formatCap(best.partnerMaxCap ?? null, best.currency);
  const nowMemberCap = formatCap(program.maxCap ?? null, program.currency);
  const partnerMemberCap = formatCap(best.adminMaxCap ?? null, best.currency);
  const nowLink = program.appDeeplink.trim() || "—";
  const partnerLink = best.suggestedDeeplink.trim() || "—";

  return (
    <div
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) event.preventDefault();
      }}
      className="bg-ggc-ink/55 fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy || undefined}
        tabIndex={-1}
        onKeyDown={onTrapKeyDown}
        className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex max-h-full w-full max-w-[760px] flex-col overflow-y-auto outline-none"
      >
        <div className="border-ggc-line flex flex-col gap-1 border-b px-6 py-4">
          <h2
            id={titleId}
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Best rate from {best.affiliateNetworkName}
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {best.offerName}
            {best.trackingModel ? ` · ${best.trackingModel}` : ""}
            {partnerRatesLine(best.partnerRates) !== "—"
              ? ` · ${partnerRatesLine(best.partnerRates)}`
              : ""}
          </p>
        </div>

        <div className="flex flex-col gap-4 px-6 py-4">
          <SideBySideCompare
            label="Now against what the partner says"
            left={{ title: "Now" }}
            right={{ title: "Partner says" }}
            rows={[
              {
                label: "Rate",
                left: <CompareValue value={nowRate} />,
                right: (
                  <CompareValue
                    value={partnerRate}
                    changed={valuesDiffer(nowRate, partnerRate)}
                  />
                ),
                same: !valuesDiffer(nowRate, partnerRate),
              },
              {
                label: "Partner max cap",
                left: <CompareValue value={nowPartnerCap} />,
                right: (
                  <CompareValue
                    value={partnerCap}
                    changed={valuesDiffer(nowPartnerCap, partnerCap)}
                  />
                ),
                same: !valuesDiffer(nowPartnerCap, partnerCap),
              },
              {
                label: "Max cap members see",
                left: <CompareValue value={nowMemberCap} />,
                right: (
                  <CompareValue
                    value={partnerMemberCap}
                    changed={valuesDiffer(nowMemberCap, partnerMemberCap)}
                  />
                ),
                same: !valuesDiffer(nowMemberCap, partnerMemberCap),
              },
              {
                label: "App link",
                left: <CompareValue value={nowLink} mono />,
                right: (
                  <CompareValue
                    value={partnerLink}
                    mono
                    changed={valuesDiffer(nowLink, partnerLink)}
                  />
                ),
                same: !valuesDiffer(nowLink, partnerLink),
              },
            ]}
          />

          <p className="text-ggc-body text-ggc-ink m-0">
            {membersGetAfterFee(best.bestRatePercent, feePercent)}
          </p>

          <label className="flex flex-col gap-1.5">
            <span className="text-ggc-body text-ggc-ink font-medium">
              App link
            </span>
            <input
              type="url"
              value={linkDraft}
              disabled={busy || !canSave}
              onChange={(event) => onLinkChange(event.target.value)}
              className="border-ggc-line bg-ggc-surface-raised text-ggc-body text-ggc-ink font-ggc-mono focus-visible:outline-ggc-focus rounded-ggc-md h-9 border px-3 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>

          {error ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {error}
            </p>
          ) : null}
        </div>

        <div className="border-ggc-line flex flex-wrap justify-end gap-2 border-t px-6 py-4">
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Close
          </Button>
          {canSave ? (
            <Button disabled={busy || !linkDraft.trim()} onClick={onSave}>
              {busy ? "Saving…" : "Save link"}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function CompareValue({
  value,
  changed = false,
  mono = false,
}: {
  value: string;
  changed?: boolean;
  mono?: boolean;
}): ReactNode {
  return (
    <span
      className={`text-ggc-body text-ggc-ink [overflow-wrap:anywhere] ${
        mono ? "font-ggc-mono text-ggc-id-body" : ""
      } ${changed ? "font-bold" : ""}`}
    >
      {value}
    </span>
  );
}
