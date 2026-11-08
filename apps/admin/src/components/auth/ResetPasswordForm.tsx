"use client";
import React, { useState } from "react";
import { useSearchParams } from "next/navigation";
import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import { linkEmail } from "@/lib/linkEmail";
import AuthAlert from "@/redesign/auth/AuthAlert";
import AuthPasswordField from "@/redesign/auth/AuthPasswordField";
import AuthShell from "@/redesign/auth/AuthShell";
import Button, { ButtonLink } from "@/redesign/ui/Button";

const MIN_PASSWORD = 8;

/**
 * The classic Reset password page, which production serves while the `auth`
 * piece is off. It draws the redesigned auth pages' parts (shell, password
 * fields with their own show and hide button, kit buttons, the alert line),
 * so it sits on the ggc page the shared auth layout paints in both themes
 * (#5807 review round 1, F2).
 */
export default function ResetPasswordForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const email = linkEmail(params.get("email")) ?? "";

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
      await apiClient.resetPassword({ email, token, password });
      setDone(true);
    } catch (err) {
      setError("This reset link is invalid or has expired. Request a new one.");
      devError("reset-password error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  if (invalidLink) {
    return (
      <AuthShell
        title="Reset password"
        subtitle="This link is missing its token."
      >
        <div className="flex flex-col gap-4 text-left">
          <AuthAlert>Invalid reset link. Please request a new one.</AuthAlert>
          <ButtonLink
            href="/forgot-password"
            variant="text"
            className="self-start"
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
        title="Password updated"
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
        {error ? <AuthAlert>{error}</AuthAlert> : null}
        <AuthPasswordField
          label="New password"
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
          {isLoading ? "Updating..." : "Update password"}
        </Button>
      </form>
    </AuthShell>
  );
}
