"use client";

import { useState } from "react";

import { apiClient } from "@/lib/api";
import {
  CASHBACK_ALLOWED_APPROVE_REASON,
  cashbackAllowedAnswer,
} from "@/lib/cashbackAllowed";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { Offer } from "@/types/api";

import Button from "../../ui/Button";
import FormField from "../../ui/FormField";
import { ErrorLine, SectionHead } from "../parts";

/**
 * Review a waiting program. Called from ProgramPage.
 * POST /admin/offer/:id/approve and /reject.
 */
export default function ReviewSection({
  offer,
  canReview,
  onDone,
}: {
  offer: Offer;
  canReview: boolean;
  onDone: (message: string) => void;
}) {
  const stored = cashbackAllowedAnswer(offer.cashback_allowed);
  const [pick, setPick] = useState<"" | "yes" | "no">(
    stored == null ? "" : stored ? "yes" : "no",
  );
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allows = pick === "yes";

  const approve = async () => {
    if (!allows) return;
    setBusy("approve");
    setError(null);
    try {
      await apiClient.approveOffer(
        offer._id,
        stored == null ? true : undefined,
      );
      onDone("Program approved. It stays off until someone switches it on.");
    } catch (failure) {
      setError(
        getApiErrorMessage(failure, "The program could not be approved."),
      );
    } finally {
      setBusy(null);
    }
  };

  const reject = async () => {
    const text = reason.trim();
    if (!text) {
      setError("Reject needs a reason.");
      return;
    }
    setBusy("reject");
    setError(null);
    try {
      await apiClient.rejectOffer(offer._id, text);
      onDone("Program rejected.");
    } catch (failure) {
      setError(
        getApiErrorMessage(failure, "The program could not be rejected."),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      className="flex flex-col gap-3"
      aria-labelledby="program-review-title"
    >
      <SectionHead
        id="program-review-title"
        title="Review"
        description="Approve stays off until Partner allows cashback is Yes. Reject needs a reason."
      />
      {error ? <ErrorLine>{error}</ErrorLine> : null}
      {canReview ? (
        <div className="rounded-ggc-xl border-ggc-line flex flex-col gap-4 border px-4 py-4">
          <FormField
            label="Partner allows cashback"
            as="select"
            value={pick}
            disabled={stored != null || busy !== null}
            options={[
              { value: "", label: "Choose" },
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
            ]}
            onChange={(event) =>
              setPick(
                event.target.value === "yes" || event.target.value === "no"
                  ? event.target.value
                  : "",
              )
            }
            help={
              stored != null
                ? "Already answered."
                : allows
                  ? "Yes unlocks Approve."
                  : CASHBACK_ALLOWED_APPROVE_REASON
            }
          />
          <Button
            disabled={!allows || busy !== null}
            title={allows ? undefined : CASHBACK_ALLOWED_APPROVE_REASON}
            onClick={() => void approve()}
          >
            {busy === "approve" ? "Approving…" : "Approve"}
          </Button>
          <FormField
            label="Reject reason"
            as="textarea"
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            help="Required to reject."
          />
          <Button
            variant="danger"
            disabled={busy !== null || reason.trim() === ""}
            onClick={() => void reject()}
          >
            {busy === "reject" ? "Rejecting…" : "Reject"}
          </Button>
        </div>
      ) : (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          An approver with brand access reviews this program.
        </p>
      )}
    </section>
  );
}
