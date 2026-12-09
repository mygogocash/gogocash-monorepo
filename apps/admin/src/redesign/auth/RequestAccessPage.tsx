"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ACCESS_SSO_ROUTE_PATH,
  CLOUDFLARE_ACCESS_LOGOUT_PATH,
} from "@/lib/cloudflareAccessSso";

import Button from "../ui/Button";
import DateTimeCell from "../ui/DateTimeCell";
import FormField, { type FormFieldOption } from "../ui/FormField";
import Notice from "../ui/Notice";
import StatusPill from "../ui/StatusPill";
import AuthAlert from "./AuthAlert";
import AuthShell from "./AuthShell";

type AccessRequestSummary = {
  id: string;
  email: string;
  displayName: string | null;
  purpose: string;
  requestedRole: string;
  requestedMarkets: string[];
  status: "pending" | "approved" | "rejected";
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type MineResponse = {
  email: string;
  whitelisted: boolean;
  request: AccessRequestSummary | null;
};

const ROLE_OPTIONS: readonly FormFieldOption[] = [
  { value: "viewer", label: "Viewer (read-only)" },
  { value: "editor", label: "Editor (operations & offers)" },
  { value: "admin", label: "Admin (approvals & region ops)" },
  { value: "accountant", label: "Accountant (payouts & audit)" },
];

export default function RequestAccessPage() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [state, setState] = useState<MineResponse | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [requestedRole, setRequestedRole] = useState("viewer");
  const [purpose, setPurpose] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [uncertainOutcome, setUncertainOutcome] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submittedNotice, setSubmittedNotice] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const outcomeRef = useRef<HTMLDivElement | null>(null);
  const [outcomeTick, setOutcomeTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch("/api/auth/access-request", {
          cache: "no-store",
        });
        let body: (Partial<MineResponse> & { message?: string }) | null = null;
        try {
          body = (await res.json()) as Partial<MineResponse> & {
            message?: string;
          };
        } catch {
          body = null;
        }
        if (cancelled) return;
        if (res.status === 503) {
          setLoadError(
            "Access requests are unavailable right now. Ask an HQ Super Admin to add your email.",
          );
          return;
        }
        if (!res.ok || typeof body?.email !== "string") {
          setLoadError(
            body?.message ||
              "Could not read your Google Access session. Sign in through Access first.",
          );
          return;
        }
        const parsed: MineResponse = {
          email: body.email,
          whitelisted: Boolean(body.whitelisted),
          request: body.request ?? null,
        };
        setLoadError("");
        setState(parsed);
        setUncertainOutcome(false);
        setSubmitError("");
        if (parsed.request) {
          setDisplayName(parsed.request.displayName ?? "");
          setRequestedRole(parsed.request.requestedRole || "viewer");
          setPurpose(parsed.request.purpose ?? "");
        }
      } catch {
        if (!cancelled) {
          setLoadError("Could not reach the server. Refresh to try again.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [reloadTick]);

  function handleCheckStatus() {
    setLoading(true);
    setLoadError("");
    setReloadTick((n) => n + 1);
  }

  useEffect(() => {
    if (outcomeTick > 0) {
      outcomeRef.current?.focus();
    }
  }, [outcomeTick]);

  function markOutcomeFocus() {
    setOutcomeTick((n) => n + 1);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting || uncertainOutcome) return;
    const trimmedPurpose = purpose.trim();
    if (trimmedPurpose.length < 10) {
      setSubmitError("Describe your purpose in at least 10 characters.");
      markOutcomeFocus();
      return;
    }

    setSubmitting(true);
    setSubmitError("");
    setSubmittedNotice("");
    try {
      const res = await fetch("/api/auth/access-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: displayName.trim() || undefined,
          requestedRole,
          purpose: trimmedPurpose,
        }),
      });
      let body: (Partial<AccessRequestSummary> & { message?: string }) | null =
        null;
      try {
        body = (await res.json()) as Partial<AccessRequestSummary> & {
          message?: string;
        };
      } catch {
        setUncertainOutcome(true);
        setSubmitError(
          "Your request may have been saved, but the server sent an unreadable reply. Check your request status before trying again.",
        );
        markOutcomeFocus();
        return;
      }

      if (res.status >= 500) {
        setUncertainOutcome(true);
        setSubmitError(
          "Your request may have been saved, but the server could not confirm it. Check your request status before trying again.",
        );
        markOutcomeFocus();
        return;
      }

      if (!res.ok || !body?.id) {
        setSubmitError(
          body?.message || "Request was not saved. Check your entry and retry.",
        );
        markOutcomeFocus();
        return;
      }
      setState((prev) =>
        prev
          ? { ...prev, request: body as AccessRequestSummary }
          : {
              email: String(body.email ?? ""),
              whitelisted: false,
              request: body as AccessRequestSummary,
            },
      );
      setSubmittedNotice(
        "Request submitted for Super Admin review. Check back here after approval.",
      );
      markOutcomeFocus();
    } catch {
      setUncertainOutcome(true);
      setSubmitError(
        "Your request may have been saved, but we could not confirm it. Check your request status before trying again.",
      );
      markOutcomeFocus();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Request admin access"
      subtitle="Signed in with Google, waiting for whitelist approval."
    >
      <div className="flex flex-col gap-4 text-left">
        {loading ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Checking your Google Access status…
          </p>
        ) : null}

        {loadError ? (
          <div className="flex flex-col gap-3">
            <AuthAlert>{loadError}</AuthAlert>
            <a
              href={CLOUDFLARE_ACCESS_LOGOUT_PATH}
              className="rounded-ggc-md border-ggc-line-strong text-ggc-ink hover:bg-ggc-hover font-ggc text-ggc-body focus-visible:outline-ggc-focus inline-flex items-center justify-center border px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Sign in with Google
            </a>
          </div>
        ) : null}

        {!loading && state?.whitelisted ? (
          <div className="flex flex-col gap-3">
            <Notice tone="confirmation">
              Your Google account ({state.email}) is already whitelisted.
            </Notice>
            <a
              href={ACCESS_SSO_ROUTE_PATH}
              className="rounded-ggc-md bg-ggc-accent text-ggc-on-accent font-ggc text-ggc-body focus-visible:outline-ggc-focus inline-flex items-center justify-center px-4 py-2.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Open GoGoCash Admin
            </a>
          </div>
        ) : null}

        {!loading && state && !state.whitelisted ? (
          <>
            <div className="rounded-ggc-lg border-ggc-line bg-ggc-surface-subtle flex items-center justify-between gap-3 border px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-ggc-caption text-ggc-ink-muted m-0">
                  Google account
                </p>
                <p className="text-ggc-body text-ggc-ink m-0 truncate font-semibold">
                  {state.email}
                </p>
              </div>
              {state.request ? (
                <StatusPill
                  label={
                    state.request.status === "pending"
                      ? "Pending review"
                      : state.request.status === "rejected"
                        ? "Rejected"
                        : "Approved"
                  }
                  tone={
                    state.request.status === "rejected" ? "danger" : "neutral"
                  }
                  sub={
                    <DateTimeCell
                      value={state.request.updatedAt}
                      variant="line"
                    />
                  }
                />
              ) : null}
            </div>

            {state.request?.status === "rejected" ? (
              <AuthAlert>
                Previous request was rejected
                {state.request.reviewNote
                  ? `: ${state.request.reviewNote}`
                  : "."}
              </AuthAlert>
            ) : null}

            {submittedNotice || submitError ? (
              <div
                ref={outcomeRef}
                tabIndex={-1}
                className="focus:outline-none"
              >
                {submittedNotice ? (
                  <Notice tone="confirmation">{submittedNotice}</Notice>
                ) : null}

                {submitError ? (
                  <div className="flex flex-col gap-2">
                    <AuthAlert>{submitError}</AuthAlert>
                    {uncertainOutcome ? (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleCheckStatus}
                      >
                        Check status
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="flex flex-col gap-4"
            >
              <FormField
                id="request-access-name"
                label="Your name"
                optional
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={120}
              />
              <FormField
                as="select"
                id="request-access-role"
                label="Requested role"
                value={requestedRole}
                onChange={(e) => setRequestedRole(e.target.value)}
                options={ROLE_OPTIONS}
              />
              <FormField
                as="textarea"
                id="request-access-purpose"
                label="Why do you need access?"
                rows={4}
                maxLength={1000}
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                help="Describe the workflow or market you handle (10–1000 characters)."
              />
              <Button
                type="submit"
                variant="primary"
                className="w-full"
                disabled={submitting || uncertainOutcome}
              >
                {submitting
                  ? "Submitting…"
                  : state.request?.status === "pending"
                    ? "Update request"
                    : "Submit access request"}
              </Button>
            </form>

            <a
              href={CLOUDFLARE_ACCESS_LOGOUT_PATH}
              className="rounded-ggc-md border-ggc-line-strong text-ggc-ink hover:bg-ggc-hover font-ggc text-ggc-body focus-visible:outline-ggc-focus inline-flex items-center justify-center border px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Switch Google account
            </a>
          </>
        ) : null}
      </div>
    </AuthShell>
  );
}
