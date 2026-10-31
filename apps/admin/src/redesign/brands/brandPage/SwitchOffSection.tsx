"use client";

import { useCallback, useState } from "react";

import type {
  AdminV2BrandSwitchedOff,
  AdminV2BrandSwitchRequest,
  AdminV2BrandSwitchResponse,
} from "@gogocash/contracts";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine } from "../../format";
import Button from "../../ui/Button";
import ConfirmDialog from "../../ui/ConfirmDialog";
import { ErrorLine } from "../parts";

function programs(count: number) {
  return `${count} ${count === 1 ? "program" : "programs"}`;
}

/**
 * "Switch off brand" (#3981): `PATCH /brand/:id/switch` (`brands:manage`).
 * Switching off asks why; the reason is saved to Platform activity under the
 * admin's name. Members stop seeing the brand and the programs that were on,
 * which are kept, with their conversions and missing-conversion claims. A
 * switched-off brand says who switched it off, when and why, and is switched
 * on again here, which shows exactly the programs the switch-off hid.
 *
 * `switchedOff` is undefined while the brand's state is still being read, so
 * neither action is offered until it is known.
 */
export default function SwitchOffSection({
  brandName,
  programCount,
  switchedOff,
  stateError,
  onSwitch,
  onDone,
}: {
  brandName: string;
  programCount: number;
  switchedOff: AdminV2BrandSwitchedOff | null | undefined;
  stateError?: string | null;
  onSwitch: (
    input: AdminV2BrandSwitchRequest,
  ) => Promise<AdminV2BrandSwitchResponse>;
  onDone: (result: AdminV2BrandSwitchResponse) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isOff = Boolean(switchedOff);

  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  const run = async (reason: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await onSwitch(
        isOff
          ? { on: true, ...(reason ? { reason } : {}) }
          : { on: false, reason },
      );
      setOpen(false);
      onDone(result);
    } catch (caught) {
      setError(
        getApiErrorMessage(
          caught,
          isOff
            ? "The brand could not be switched on."
            : "The brand could not be switched off.",
        ),
      );
    } finally {
      setBusy(false);
    }
  };

  const hidden = switchedOff ? programs(switchedOff.program_count) : "";

  return (
    <section
      aria-labelledby="brand-off-title"
      className={`rounded-ggc-xl flex flex-wrap items-center gap-4 border px-4 py-3.5 ${
        isOff
          ? "bg-ggc-subtle border-ggc-line"
          : "bg-ggc-danger-soft border-[color-mix(in_srgb,var(--color-ggc-danger)_30%,var(--color-ggc-surface))]"
      }`}
    >
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-0.5">
        <h2
          id="brand-off-title"
          className={`text-ggc-body m-0 font-bold ${isOff ? "text-ggc-ink" : "text-ggc-danger"}`}
        >
          {switchedOff
            ? `${brandName} is switched off`
            : `Switch off ${brandName}`}
        </h2>
        {switchedOff ? (
          <>
            <p className="text-ggc-body text-ggc-ink m-0">
              {`Members don't see ${brandName} or the ${hidden} it hid. Its programs, conversions and missing-conversion claims are kept.`}
            </p>
            <p className="text-ggc-body text-ggc-ink m-0">
              {`Reason: ${switchedOff.reason}`}
            </p>
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {`Switched off by ${switchedOff.by} · ${formatDateTimeLine(switchedOff.at)}`}
            </p>
          </>
        ) : (
          <p className="text-ggc-body text-ggc-ink m-0">
            {`Members stop seeing ${brandName} and its ${programs(programCount)}. Its programs, conversions and missing-conversion claims stay as they are, and you can switch it on again here.`}
          </p>
        )}
        {stateError ? <ErrorLine>{stateError}</ErrorLine> : null}
      </div>
      {switchedOff ? (
        <Button variant="primary" onClick={() => setOpen(true)}>
          Switch on again
        </Button>
      ) : (
        <Button
          variant="dangerOutline"
          disabled={switchedOff === undefined}
          onClick={() => setOpen(true)}
        >
          Switch off brand
        </Button>
      )}

      <ConfirmDialog
        open={open}
        title={
          isOff ? `Switch ${brandName} on again?` : `Switch off ${brandName}?`
        }
        consequence={
          isOff
            ? `Members see ${brandName} again, with the ${hidden} the switch-off hid. Programs that were off before it stay off.`
            : `Members stop seeing ${brandName} and its programs until it is switched on again. Its programs, conversions and missing-conversion claims are kept.`
        }
        confirmLabel={
          isOff ? `Switch ${brandName} on again` : `Switch off ${brandName}`
        }
        tone={isOff ? "primary" : "danger"}
        reason={{ required: !isOff }}
        busy={busy}
        error={error}
        onConfirm={(reason) => void run(reason)}
        onCancel={close}
      />
    </section>
  );
}
