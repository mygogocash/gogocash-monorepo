"use client";
import React, { useState } from "react";
import { useUserInvalid } from "@/hooks/useUserInvalid";
import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import AuthAlert from "@/redesign/auth/AuthAlert";
import AuthShell from "@/redesign/auth/AuthShell";
import Button, { ButtonLink } from "@/redesign/ui/Button";
import FormField from "@/redesign/ui/FormField";
import Notice from "@/redesign/ui/Notice";

/**
 * The classic Forgot password page, which production serves while the `auth`
 * piece is off. It draws the redesigned auth pages' parts (shell, kit field
 * and buttons, the alert line and the green notice), so it sits on the ggc
 * page the shared auth layout paints in both themes (#5807 review round 1,
 * F2).
 */
export default function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const emailCheck = useUserInvalid();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    try {
      const res = await apiClient.requestPasswordReset(email.trim());
      setMessage(
        res.message ??
          "If that email is registered, a reset link has been sent.",
      );
      setSent(true);
    } catch (err) {
      // The backend returns a generic message; only show an error on transport failure.
      setError("Could not send the reset email. Please try again.");
      devError("forgot-password error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell
      title="Forgot password"
      subtitle="Enter your email and we'll send you a reset link."
    >
      {sent ? (
        <div className="flex flex-col gap-4 text-left">
          <Notice tone="confirmation">{message}</Notice>
          <ButtonLink href="/signin" variant="text" className="self-start">
            ← Back to sign in
          </ButtonLink>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="flex flex-col gap-6 text-left">
          {error ? <AuthAlert>{error}</AuthAlert> : null}
          <FormField
            label="Email"
            placeholder="you@gogocash.co"
            type="email"
            value={email}
            state={emailCheck.invalid ? "invalid" : "default"}
            onBlur={emailCheck.onBlur}
            onChange={(e) => {
              setEmail(e.target.value);
              emailCheck.onChange(e);
            }}
          />
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={isLoading || !email.trim()}
          >
            {isLoading ? "Sending..." : "Send reset link"}
          </Button>
          <ButtonLink href="/signin" variant="text" className="self-center">
            Back to sign in
          </ButtonLink>
        </form>
      )}
    </AuthShell>
  );
}
