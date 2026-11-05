"use client";

import type { ReactNode } from "react";

import type { SystemFeePercent } from "@/lib/commissionFee";

import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import SideBySideCompare from "../ui/SideBySideCompare";
import {
  formatCap,
  formatPartnerRatePercent,
  formatRatePercent,
  hasPartnerPercent,
  membersGetAfterFee,
  partnerRatesLine,
  valuesDiffer,
} from "./commissionModel";
import type { BestRateResponse, CommissionProgramRow } from "./commissionApi";

export type BestRateDialogProps = {
  open: boolean;
  program: CommissionProgramRow;
  best: BestRateResponse;
  /** Fee Structure's fee, from `useSystemFeePercent()` (#5538). */
  fee: SystemFeePercent;
  linkDraft: string;
  busy?: boolean;
  error?: string | null;
  canSave: boolean;
  onLinkChange: (value: string) => void;
  onSave: () => void;
  onClose: () => void;
  /** Where focus goes on close when the opener cannot take it: Get best rate, which is off while the rate loads, so a browser drops focus before the pop-up opens. */
  returnFocus?: () => HTMLElement | null;
};

/**
 * Board 1B: best rate fetched. Now against what the partner says, changes in
 * bold, what members get after the fee, and Save link. 760px wide for
 * SideBySideCompare (not the 440px side panel). Drawn in the kit Dialog, which
 * holds the shell's rules: focus moves in, Tab stays inside, Escape closes,
 * and while the link saves focus rests on the pop-up, never on the page
 * behind (#5210).
 */
export default function BestRateDialog(props: BestRateDialogProps) {
  if (!props.open) return null;
  return <OpenBestRateDialog {...props} />;
}

function OpenBestRateDialog({
  program,
  best,
  fee,
  linkDraft,
  busy = false,
  error,
  canSave,
  onLinkChange,
  onSave,
  onClose,
  returnFocus,
}: BestRateDialogProps) {
  const nowRate = formatRatePercent(program.adminCommission);
  const partnerRate = formatPartnerRatePercent(best.bestRatePercent);
  // #5491 review: with no partner percent the Rate row has nothing to
  // compare, so it is neither a change nor the same.
  const ratesCompared = hasPartnerPercent(best.bestRatePercent);
  const nowPartnerCap = formatCap(
    program.partnerMaxCap ?? null,
    program.currency,
  );
  const partnerCap = formatCap(best.partnerMaxCap ?? null, best.currency);
  const nowMemberCap = formatCap(program.maxCap ?? null, program.currency);
  const partnerMemberCap = formatCap(best.adminMaxCap ?? null, best.currency);
  const nowLink = program.appDeeplink.trim() || "—";
  const partnerLink = best.suggestedDeeplink.trim() || "—";
  const partnerRates = partnerRatesLine(best.partnerRates);

  return (
    <Dialog
      title={`Best rate from ${best.affiliateNetworkName}`}
      subtitle={`${best.offerName}${
        best.trackingModel ? ` · ${best.trackingModel}` : ""
      }${partnerRates !== "—" ? ` · ${partnerRates}` : ""}`}
      width={760}
      busy={busy}
      onClose={onClose}
      returnFocus={returnFocus}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            Close
          </Button>
          {canSave ? (
            <Button disabled={busy || !linkDraft.trim()} onClick={onSave}>
              {busy ? "Saving…" : "Save link"}
            </Button>
          ) : null}
        </>
      }
    >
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
                changed={ratesCompared && valuesDiffer(nowRate, partnerRate)}
              />
            ),
            same: ratesCompared
              ? !valuesDiffer(nowRate, partnerRate)
              : undefined,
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
        {membersGetAfterFee(best.bestRatePercent, fee)}
      </p>

      <label className="flex flex-col gap-1.5">
        <span className="text-ggc-body text-ggc-ink font-medium">App link</span>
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
    </Dialog>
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
