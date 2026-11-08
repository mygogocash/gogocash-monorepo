"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";

import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { linkEmail } from "@/lib/linkEmail";

import Button, { ButtonLink } from "../ui/Button";
import AuthPasswordField from "./AuthPasswordField";
import AuthShell from "./AuthShell";
import {
  MIN_PASSWORD,
  PASSWORDS_DONT_MATCH,
  TYPE_PASSWORD_AGAIN,
  passwordPairProblem,
  type PasswordPairProblem,
} from "./passwordPair";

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
  const [problem, setProblem] = useState<PasswordPairProblem | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState("");

  const invalidLink = !token || !email;

  // Save password is always on (#5705 P2-18, review r1 L3): a grey button with
  // no words tells the admin nothing. The words come on submit, on the first
  // field that needs an answer, which takes focus.
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isLoading) return;
    setError("");
    // Read the boxes themselves: an autofill that fires no input event
    // leaves the state empty while the boxes are full.
    const form = event.currentTarget;
    const typed = new FormData(form);
    const passwordValue = String(typed.get("password") ?? password);
    const confirmValue = String(typed.get("confirm") ?? confirm);
    setPassword(passwordValue);
    setConfirm(confirmValue);
    const found = passwordPairProblem(passwordValue, confirmValue);
    setProblem(found);
    if (found) {
      const field = found === "short" ? "password" : "confirm";
      (form.elements.namedItem(field) as HTMLElement | null)?.focus();
      return;
    }
    setIsLoading(true);
    try {
      await apiClient.resetPassword({ email, token, password: passwordValue });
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
          name="password"
          value={password}
          onChange={(value) => {
            setPassword(value);
            if (problem === "short" && value.length >= MIN_PASSWORD) {
              setProblem(null);
            }
          }}
          autoComplete="new-password"
          state={problem === "short" ? "invalid" : "default"}
          help={`At least ${MIN_PASSWORD} characters.`}
        />
        <AuthPasswordField
          label="Confirm password"
          name="confirm"
          value={confirm}
          onChange={(value) => {
            setConfirm(value);
            if (problem !== "short") setProblem(null);
          }}
          autoComplete="new-password"
          state={
            problem === "confirmEmpty" || problem === "mismatch"
              ? "invalid"
              : "default"
          }
          help={
            problem === "confirmEmpty"
              ? TYPE_PASSWORD_AGAIN
              : problem === "mismatch"
                ? PASSWORDS_DONT_MATCH
                : undefined
          }
        />
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={isLoading}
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
