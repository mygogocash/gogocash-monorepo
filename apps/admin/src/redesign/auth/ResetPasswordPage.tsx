"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";

import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { linkEmail } from "@/lib/linkEmail";

import Button, { ButtonLink } from "../ui/Button";
import AuthPasswordField from "./AuthPasswordField";
import AuthShell from "./AuthShell";

const MIN_PASSWORD = 8;

export const PASSWORDS_DONT_MATCH = "Passwords don't match";
export const LINK_EXPIRED_OR_USED = "Link expired or used";
export const PASSWORD_SAVED = "Password saved";

function ResetPasswordForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const email = linkEmail(params.get("email")) ?? "";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState("");

  const invalidLink = !token || !email;
  const canSubmit =
    password.length >= MIN_PASSWORD && confirm.length >= MIN_PASSWORD;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isLoading) return;
    setError("");
    setMismatch(false);
    if (password !== confirm) {
      setMismatch(true);
      return;
    }
    setIsLoading(true);
    try {
      await apiClient.resetPassword({ email, token, password });
      setDone(true);
    } catch (err) {
      setExpired(true);
      setError(LINK_EXPIRED_OR_USED);
      devError("reset-password error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  if (invalidLink || expired) {
    return (
      <AuthShell
        title="Reset password"
        subtitle="This reset link works for 1 hour and only once."
      >
        <div className="flex flex-col gap-4 text-left">
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {LINK_EXPIRED_OR_USED}
          </p>
          <ButtonLink
            href="/forgot-password"
            variant="primary"
            className="w-full"
          >
            Request a new reset link
          </ButtonLink>
        </div>
      </AuthShell>
    );
  }

  if (done) {
    return (
      <AuthShell
        title={PASSWORD_SAVED}
        subtitle="You can now sign in with your new password."
      >
        <ButtonLink href="/signin" variant="primary" className="w-full">
          Go to sign in
        </ButtonLink>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Reset password"
      subtitle={`Set a new password for ${email}.`}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-6 text-left">
        {error && !expired ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}
        <AuthPasswordField
          label="New password"
          value={password}
          onChange={setPassword}
          autoComplete="new-password"
          help={`At least ${MIN_PASSWORD} characters.`}
        />
        <AuthPasswordField
          label="Confirm password"
          value={confirm}
          onChange={(value) => {
            setConfirm(value);
            setMismatch(false);
          }}
          autoComplete="new-password"
          state={mismatch ? "invalid" : "default"}
          help={mismatch ? PASSWORDS_DONT_MATCH : undefined}
        />
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={!canSubmit || isLoading}
        >
          {isLoading ? "Saving" : "Save password"}
        </Button>
      </form>
    </AuthShell>
  );
}

/**
 * Page 81 · Reset password (#4333): boards 3A–3D.
 */
export default function ResetPasswordPage() {
  return (
    <Suspense
      fallback={
        <AuthShell
          title="Reset password"
          subtitle="Set a new password for your account."
        >
          <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
        </AuthShell>
      }
    >
      <ResetPasswordForm />
    </Suspense>
  );
}
