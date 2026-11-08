"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";

import Button, { ButtonLink } from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import AuthShell from "./AuthShell";

export const RESET_LINK_SENT =
  "If that email is registered, a reset link has been sent.";

/**
 * Page 81 · Forgot password (#4333): boards 2A (form) and 2B (reset link sent).
 */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState(RESET_LINK_SENT);
  const [error, setError] = useState("");

  // Send reset link is always on (#5705 P2-18, review r1 L3), as Sign in is:
  // a password manager can fill the box without an input event, and a grey
  // button with no words tells the admin nothing. The words come on submit.
  const [attempted, setAttempted] = useState(false);
  const emailMissing = attempted && email.trim().length === 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isLoading) return;
    // Read the box itself: an autofill that fires no input event leaves the
    // state empty while the box is full.
    const form = event.currentTarget;
    const emailValue = String(new FormData(form).get("email") ?? email);
    setEmail(emailValue);
    if (emailValue.trim().length === 0) {
      setAttempted(true);
      setError("");
      (form.elements.namedItem("email") as HTMLElement | null)?.focus();
      return;
    }
    setIsLoading(true);
    setError("");
    try {
      const res = await apiClient.requestPasswordReset(emailValue.trim());
      setMessage(res.message ?? RESET_LINK_SENT);
      setSent(true);
    } catch (err) {
      setError("Could not send the reset email. Please try again.");
      devError("forgot-password error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  if (sent) {
    return (
      <AuthShell
        title="Forgot password"
        subtitle="Check your inbox for the reset link."
      >
        <div className="flex flex-col gap-4 text-left">
          <Notice tone="confirmation">{message}</Notice>
          <ButtonLink href="/signin" variant="primary" className="w-full">
            Back to sign in
          </ButtonLink>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Forgot password"
      subtitle="Enter your email and we'll send you a reset link."
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-6 text-left">
        {error ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}
        <FormField
          label="Email"
          name="email"
          type="email"
          value={email}
          autoComplete="username"
          onChange={(event) => setEmail(event.target.value)}
          state={emailMissing ? "invalid" : "default"}
          help={emailMissing ? "Type your email." : undefined}
        />
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={isLoading}
        >
          {isLoading ? "Sending" : "Send reset link"}
        </Button>
        <Link
          href="/signin"
          className="font-ggc text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus self-center rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Back to sign in
        </Link>
      </form>
    </AuthShell>
  );
}
