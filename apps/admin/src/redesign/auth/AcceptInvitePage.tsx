"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";

import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { linkEmail } from "@/lib/linkEmail";

import Button, { ButtonLink } from "../ui/Button";
import FormField from "../ui/FormField";
import AuthPasswordField from "./AuthPasswordField";
import AuthShell from "./AuthShell";
import {
  MIN_PASSWORD,
  PASSWORDS_DONT_MATCH,
  TYPE_PASSWORD_AGAIN,
  passwordPairProblem,
  type PasswordPairProblem,
} from "./passwordPair";

export const INVITE_EXPIRED_OR_USED = "Invite expired or used";
export const ACCOUNT_READY = "Account ready";

function AcceptInviteForm() {
  const params = useSearchParams();
  const token = (params.get("token") ?? "").trim();
  const email = linkEmail(params.get("email")) ?? "";

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<PasswordPairProblem | null>(null);
  const [expired, setExpired] = useState(false);
  const [error, setError] = useState("");

  const invalidLink = !token || !email;

  // Create account is always on (#5705 P2-18, review r1 L3): a grey button with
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
    const usernameValue = String(typed.get("username") ?? username);
    const passwordValue = String(typed.get("password") ?? password);
    const confirmValue = String(typed.get("confirm") ?? confirm);
    setUsername(usernameValue);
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
      await apiClient.acceptInvite({
        email,
        token,
        password: passwordValue,
        username: usernameValue.trim() || undefined,
      });
      setDone(true);
    } catch (err) {
      // Board 4B words for an invalid/expired invite; keep other API words.
      const apiWords = getApiErrorMessage(err, INVITE_EXPIRED_OR_USED);
      setExpired(true);
      setError(
        /invalid|expired|used/i.test(apiWords)
          ? INVITE_EXPIRED_OR_USED
          : apiWords,
      );
      devError("accept-invite error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  if (invalidLink || expired) {
    return (
      <AuthShell
        title="Accept invite"
        subtitle="An invite works for 7 days and only once."
      >
        <div className="flex flex-col gap-4 text-left">
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {INVITE_EXPIRED_OR_USED}
          </p>
          <ButtonLink href="/signin" variant="primary" className="w-full">
            Back to sign in
          </ButtonLink>
        </div>
      </AuthShell>
    );
  }

  if (done) {
    return (
      <AuthShell
        title={ACCOUNT_READY}
        subtitle="You can now sign in to GoGoCash Admin."
      >
        <ButtonLink href="/signin" variant="primary" className="w-full">
          Go to sign in
        </ButtonLink>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Accept invite"
      subtitle={`Set up your admin account for ${email}.`}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-6 text-left">
        {error && !expired ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {error}
          </p>
        ) : null}
        <FormField
          label="Display name"
          optional
          name="username"
          type="text"
          value={username}
          placeholder={email.split("@")[0]}
          onChange={(event) => setUsername(event.target.value)}
        />
        <AuthPasswordField
          label="Password"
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
          {isLoading ? "Creating account" : "Create account"}
        </Button>
      </form>
    </AuthShell>
  );
}

/**
 * Page 81 · Accept invite (#4333): boards 4A–4C.
 */
export default function AcceptInvitePage() {
  return (
    <Suspense
      fallback={
        <AuthShell title="Accept invite" subtitle="Set up your admin account.">
          <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
        </AuthShell>
      }
    >
      <AcceptInviteForm />
    </Suspense>
  );
}
