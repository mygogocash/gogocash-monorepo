"use client";

import { useRef, useState } from "react";

import { ControlButton } from "@/components/ui/control/Control";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { CARD_CLASS, CardDescription, CardTitle } from "./brandPageUi";

/** The API's code for a delete refused over links or a grouping (#2875). */
export const BRAND_DELETE_BLOCKED = "BRAND_DELETE_BLOCKED";

type Step = "idle" | "confirm" | "blocked" | "force-confirm";

const ERROR_CLASS =
  "text-head-sm mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300";
const WARNING_CLASS =
  "text-head-sm mt-4 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-600";

/**
 * Delete (switch off) a brand. The API refuses while the brand still has
 * links or an active grouping and says why; that reason is shown here as is.
 * A superadmin may then delete anyway, which switches every link off.
 *
 * Before the delete is confirmed, the API's warnings are shown as is: they
 * do not block the delete (e.g. a grouping that moved links out of this
 * brand can no longer put them back once it is deleted).
 */
export default function BrandDeleteCard({
  brandName,
  canForce,
  onDelete,
  onDeleted,
  loadWarnings,
}: {
  brandName: string;
  /** Superadmin: may force a delete the API refused. */
  canForce: boolean;
  onDelete: (options: { force: boolean }) => Promise<unknown>;
  onDeleted: () => void;
  /** What the delete would cost without blocking it, asked on Delete brand…. */
  loadWarnings?: () => Promise<{ warnings: string[] }>;
}) {
  const [step, setStep] = useState<Step>("idle");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  // Only the latest check may write state: Cancel then Delete brand… again
  // must not let an earlier, slower check enable Delete early.
  const checkId = useRef(0);

  const startDelete = async () => {
    setError(null);
    setWarnings([]);
    setStep("confirm");
    if (!loadWarnings) return;
    const id = ++checkId.current;
    setChecking(true);
    try {
      const result = await loadWarnings();
      if (id === checkId.current) setWarnings(result.warnings ?? []);
    } catch {
      // The warning is advice, not a block: say it could not be checked.
      if (id === checkId.current) {
        setWarnings([
          `Could not check whether a grouping moved links out of ${brandName}. If one did, undoing it after this delete leaves those links where they are.`,
        ]);
      }
    } finally {
      if (id === checkId.current) setChecking(false);
    }
  };

  const run = async (force: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await onDelete({ force });
      onDeleted();
    } catch (caught) {
      const code = (caught as { code?: unknown } | null)?.code;
      setError(
        getApiErrorMessage(caught, "Could not delete the brand. Try again."),
      );
      setStep(!force && code === BRAND_DELETE_BLOCKED ? "blocked" : "idle");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={CARD_CLASS} aria-labelledby="brand-delete-title">
      <div id="brand-delete-title">
        <CardTitle>Delete brand</CardTitle>
      </div>
      <CardDescription>
        Switches {brandName} off. A brand that still has links, or was made with
        Group links, cannot be deleted until its links are unlinked or the
        grouping is undone.
      </CardDescription>

      {step !== "idle" && warnings.length ? (
        <ul role="status" className={WARNING_CLASS}>
          {warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}

      {error ? (
        <p role="alert" className={ERROR_CLASS}>
          {error}
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {step === "idle" ? (
          <ControlButton
            role="danger"
            disabled={busy}
            onClick={() => void startDelete()}
          >
            Delete brand…
          </ControlButton>
        ) : null}

        {step === "confirm" ? (
          <>
            <span className="text-head-sm text-gray-900 dark:text-white">
              Delete {brandName}?
            </span>
            <ControlButton
              role="danger"
              disabled={busy || checking}
              onClick={() => void run(false)}
            >
              {busy ? "Deleting…" : checking ? "Checking…" : "Delete"}
            </ControlButton>
            <ControlButton
              role="secondary"
              disabled={busy}
              onClick={() => setStep("idle")}
            >
              Cancel
            </ControlButton>
          </>
        ) : null}

        {step === "blocked" ? (
          <>
            {canForce ? (
              <ControlButton
                role="danger"
                disabled={busy}
                onClick={() => setStep("force-confirm")}
              >
                Delete anyway…
              </ControlButton>
            ) : null}
            <ControlButton
              role="secondary"
              disabled={busy}
              onClick={() => {
                setError(null);
                setStep("idle");
              }}
            >
              Close
            </ControlButton>
          </>
        ) : null}

        {step === "force-confirm" ? (
          <>
            <span className="text-head-sm text-gray-900 dark:text-white">
              Every link of {brandName} will be switched off. This is recorded
              under your name.
            </span>
            <ControlButton
              role="danger"
              disabled={busy}
              onClick={() => void run(true)}
            >
              {busy ? "Deleting…" : "Delete anyway"}
            </ControlButton>
            <ControlButton
              role="secondary"
              disabled={busy}
              onClick={() => setStep("blocked")}
            >
              Cancel
            </ControlButton>
          </>
        ) : null}
      </div>
    </section>
  );
}
