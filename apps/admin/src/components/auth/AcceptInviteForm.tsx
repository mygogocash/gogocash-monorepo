"use client";
import React, { useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { linkEmail } from "@/lib/linkEmail";
import AuthAlert from "@/redesign/auth/AuthAlert";
import AuthPasswordField from "@/redesign/auth/AuthPasswordField";
import AuthShell from "@/redesign/auth/AuthShell";
import Button, { ButtonLink } from "@/redesign/ui/Button";
import FormField from "@/redesign/ui/FormField";

const MIN_PASSWORD = 8;

/**
 * The classic Accept invite page, which production serves while the `auth`
 * piece is off. It draws the redesigned auth pages' parts (shell, kit field,
 * password fields with their own show and hide button, kit buttons, the
 * alert line), so it sits on the ggc page the shared auth layout paints in
 * both themes (#5807 review round 1, F2).
 */
export default function AcceptInviteForm() {
  const params = useSearchParams();
  const token = (params.get("token") ?? "").trim();
  const email = linkEmail(params.get("email")) ?? "";

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  const invalidLink = !token || !email;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password.length < MIN_PASSWORD) {
      setError(`Password must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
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
      setError(
        getApiErrorMessage(
          err,
          "This invitation is invalid or has expired. Ask an admin to re-send it.",
        ),
      );
      devError("accept-invite error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  if (invalidLink) {
    return (
      <AuthShell
        title="Accept invitation"
        subtitle="This invite link is missing its token."
      >
        <div className="flex flex-col gap-4 text-left">
          <AuthAlert>
            Invalid invitation link. Ask an admin to re-send your invite.
          </AuthAlert>
          <ButtonLink href="/signin" variant="text" className="self-start">
            Back to sign in
          </ButtonLink>
        </div>
      </AuthShell>
    );
  }

  if (done) {
    return (
      <AuthShell
        title="Account created"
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
      title="Accept invitation"
      subtitle={`Set up your admin account for ${email}.`}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-6 text-left">
        {error ? <AuthAlert>{error}</AuthAlert> : null}
        <FormField
          label="Display name"
          placeholder={email.split("@")[0]}
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <AuthPasswordField
          label="Password"
          placeholder="••••••••"
          value={password}
          autoComplete="new-password"
          onChange={setPassword}
        />
        <AuthPasswordField
          label="Confirm password"
          placeholder="••••••••"
          value={confirm}
          autoComplete="new-password"
          onChange={setConfirm}
        />
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={isLoading}
        >
          {isLoading ? "Creating account..." : "Create account"}
        </Button>
      </form>
    </AuthShell>
  );
}
