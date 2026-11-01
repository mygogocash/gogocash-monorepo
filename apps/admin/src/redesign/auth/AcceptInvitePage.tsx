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

const MIN_PASSWORD = 8;

const PASSWORDS_DONT_MATCH = "Passwords don't match";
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
      await apiClient.acceptInvite({
        email,
        token,
        password,
        username: username.trim() || undefined,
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
