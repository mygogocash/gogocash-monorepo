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

/** The switch the open dialog was opened for, fixed until it closes. */
type Opened = { on: boolean; hidden: string };

/**
 * "Switch off brand" (#3981): `PATCH /brand/:id/switch` (`brands:manage`).
 * Switching off asks why; the reason is saved to Platform activity under the
 * admin's name. Members stop seeing the brand and the programs that were on,
 * which are kept, with their conversions and missing-conversion claims. A
 * switched-off brand says who switched it off, when and why, and is switched
 * on again here, which shows exactly the programs the switch-off hid.
 *
 * `switchedOff` is undefined while the brand's state is still being read, so
 * neither action is offered until it is known. A brand deleted with
 * `DELETE /brand/:id` (`deleted`) has no switch. After a refusal the page
 * reads the state again (`onRefused`); the open dialog keeps the switch it
 * was opened for, and the frame shows the new state once it closes.
 */
export default function SwitchOffSection({
  brandName,
  programCount,
  switchedOff,
  deleted = false,
  stateError,
  onSwitch,
  onDone,
  onRefused,
}: {
  brandName: string;
  programCount: number;
  switchedOff: AdminV2BrandSwitchedOff | null | undefined;
  deleted?: boolean;
  stateError?: string | null;
  onSwitch: (
    input: AdminV2BrandSwitchRequest,
  ) => Promise<AdminV2BrandSwitchResponse>;
  onDone: (result: AdminV2BrandSwitchResponse) => void;
  onRefused?: () => void;
}) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const close = useCallback(() => {
    setOpened(null);
    setError(null);
  }, []);

  const run = async (dialog: Opened, reason: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await onSwitch(
        dialog.on
          ? { on: true, ...(reason ? { reason } : {}) }
          : { on: false, reason },
      );
      setOpened(null);
      onDone(result);
    } catch (caught) {
      setError(
        getApiErrorMessage(
          caught,
          dialog.on
            ? "The brand could not be switched on."
            : "The brand could not be switched off.",
        ),
      );
      onRefused?.();
    } finally {
      setBusy(false);
    }
  };

  const isOff = Boolean(switchedOff);
  const quiet = isOff || (deleted && !switchedOff);

  return (
    <section
      aria-labelledby="brand-off-title"
      className={`rounded-ggc-xl flex flex-wrap items-center gap-4 border px-4 py-3.5 ${
        quiet
          ? "bg-ggc-subtle border-ggc-line"
          : "bg-ggc-danger-soft border-[color-mix(in_srgb,var(--color-ggc-danger)_30%,var(--color-ggc-surface))]"
      }`}
    >
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-0.5">
        <h2
          id="brand-off-title"
          className={`text-ggc-body m-0 font-bold ${quiet ? "text-ggc-ink" : "text-ggc-danger"}`}
        >
          {switchedOff
            ? `${brandName} is switched off`
            : deleted
              ? `${brandName} is deleted`
              : `Switch off ${brandName}`}
        </h2>
        {switchedOff ? (
          <>
            <p className="text-ggc-body text-ggc-ink m-0">
              {`Members don't see ${brandName} or the ${programs(switchedOff.program_count)} it hid. Its programs, conversions and missing-conversion claims are kept.`}
            </p>
            <p className="text-ggc-body text-ggc-ink m-0">
              {`Reason: ${switchedOff.reason}`}
            </p>
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {`Switched off by ${switchedOff.by} · ${formatDateTimeLine(switchedOff.at)}`}
            </p>
          </>
        ) : deleted ? (
          <p className="text-ggc-body text-ggc-ink m-0">
            It was deleted, not switched off, so it cannot be switched on again
            here.
          </p>
        ) : (
          <p className="text-ggc-body text-ggc-ink m-0">
            {`Members stop seeing ${brandName} and its ${programs(programCount)}. Its programs, conversions and missing-conversion claims stay as they are, and you can switch it on again here.`}
          </p>
        )}
        {stateError ? <ErrorLine>{stateError}</ErrorLine> : null}
      </div>
      {switchedOff ? (
        <Button
          variant="primary"
          onClick={() =>
            setOpened({
              on: true,
              hidden: programs(switchedOff.program_count),
            })
          }
        >
          Switch on again
        </Button>
      ) : deleted ? null : (
        <Button
          variant="dangerOutline"
          disabled={switchedOff === undefined}
          onClick={() => setOpened({ on: false, hidden: "" })}
        >
          Switch off brand
        </Button>
      )}

      <ConfirmDialog
        open={opened !== null}
        title={
          opened?.on
            ? `Switch ${brandName} on again?`
            : `Switch off ${brandName}?`
        }
        consequence={
          opened?.on
            ? `Members see ${brandName} again, with the ${opened.hidden} the switch-off hid. Programs that were off before it stay off.`
            : `Members stop seeing ${brandName} and its programs until it is switched on again. Its programs, conversions and missing-conversion claims are kept.`
        }
        confirmLabel={
          opened?.on
            ? `Switch ${brandName} on again`
            : `Switch off ${brandName}`
        }
        tone={opened?.on ? "primary" : "danger"}
        reason={{ required: !opened?.on }}
        busy={busy}
        error={error}
        onConfirm={(reason) => {
          if (opened) void run(opened, reason);
        }}
        onCancel={close}
      />
    </section>
  );
}
