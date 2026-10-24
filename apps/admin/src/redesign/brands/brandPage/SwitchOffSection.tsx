"use client";

import { useRef, useState } from "react";

import { BRAND_DELETE_BLOCKED } from "@/components/brand/BrandDeleteCard";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import Button from "../../ui/Button";
import { Dialog, ErrorLine } from "../parts";

type Step = "idle" | "confirm" | "blocked" | "force";

/**
 * "Switch off brand": the danger frame and its dialog. It calls today's
 * `DELETE /brand/:id`, which switches the brand off (`brands:manage`). The
 * API refuses while the brand still has programs or a Group links grouping
 * and says why; a superadmin may then switch it off anyway, which switches
 * off every program too and is recorded under their name. The board's reason
 * box and "switch it on again" need the server first, so they are left out.
 */
export default function SwitchOffSection({
  brandName,
  programCount,
  canForce,
  onSwitchOff,
  loadWarnings,
  onDone,
}: {
  brandName: string;
  programCount: number;
  canForce: boolean;
  onSwitchOff: (options: { force: boolean }) => Promise<unknown>;
  loadWarnings: () => Promise<{ warnings: string[] }>;
  onDone: () => void;
}) {
  const [step, setStep] = useState<Step>("idle");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const checkId = useRef(0);

  const open = async () => {
    setError(null);
    setWarnings([]);
    setStep("confirm");
    const id = ++checkId.current;
    setChecking(true);
    try {
      const result = await loadWarnings();
      if (id === checkId.current) setWarnings(result.warnings ?? []);
    } catch {
      if (id === checkId.current) {
        setWarnings([
          `Could not check whether a grouping moved programs out of ${brandName}. If one did, undoing it afterwards leaves those programs where they are.`,
        ]);
      }
    } finally {
      if (id === checkId.current) setChecking(false);
    }
  };

  const close = () => {
    checkId.current += 1;
    setStep("idle");
    setError(null);
  };

  const run = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onSwitchOff({ force });
      setStep("idle");
      onDone();
    } catch (caught) {
      const code = (caught as { code?: unknown } | null)?.code;
      setError(
        getApiErrorMessage(caught, "The brand could not be switched off."),
      );
      if (!force && code === BRAND_DELETE_BLOCKED) setStep("blocked");
    } finally {
      setBusy(false);
    }
  };

  const programs = `${programCount} ${programCount === 1 ? "program" : "programs"}`;

  return (
    <section
      aria-labelledby="brand-off-title"
      className="rounded-ggc-xl bg-ggc-danger-soft flex flex-wrap items-center gap-4 border border-[color-mix(in_srgb,var(--color-ggc-danger)_30%,var(--color-ggc-surface))] px-4 py-3.5"
    >
      <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-0.5">
        <h2
          id="brand-off-title"
          className="text-ggc-body text-ggc-danger m-0 font-bold"
        >
          Switch off {brandName}
        </h2>
        <p className="text-ggc-body text-ggc-ink m-0">
          Switches the brand off. While it still has programs or a Group links
          grouping, only a superadmin can, and its {programs} are switched off
          with it.
        </p>
      </div>
      <Button variant="dangerOutline" onClick={() => void open()}>
        Switch off brand
      </Button>

      {step !== "idle" ? (
        <Dialog
          title={`Switch off ${brandName}?`}
          onClose={close}
          footer={
            step === "confirm" ? (
              <>
                <Button variant="secondary" disabled={busy} onClick={close}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={busy || checking}
                  onClick={() => void run(false)}
                >
                  {busy
                    ? "Switching off…"
                    : checking
                      ? "Checking…"
                      : "Switch off brand"}
                </Button>
              </>
            ) : step === "blocked" ? (
              <>
                <Button variant="secondary" disabled={busy} onClick={close}>
                  Close
                </Button>
                {canForce ? (
                  <Button
                    variant="danger"
                    disabled={busy}
                    onClick={() => setStep("force")}
                  >
                    Switch off anyway
                  </Button>
                ) : null}
              </>
            ) : (
              <>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setStep("blocked")}
                >
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={() => void run(true)}
                >
                  {busy ? "Switching off…" : "Switch off anyway"}
                </Button>
              </>
            )
          }
        >
          {step === "force" ? (
            <p className="m-0">
              Every program of {brandName} is switched off too. This is recorded
              under your name.
            </p>
          ) : (
            <p className="m-0">
              GoGoCash checks {brandName} first: it refuses while the brand
              still has programs or a Group links grouping, and says why.
            </p>
          )}
          {warnings.length ? (
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
              {warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          ) : null}
          {error ? <ErrorLine>{error}</ErrorLine> : null}
        </Dialog>
      ) : null}
    </section>
  );
}
