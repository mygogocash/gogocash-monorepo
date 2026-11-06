"use client";

import Link from "next/link";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";

import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { signInAdmin } from "@/lib/adminSignIn";
import { apiClient } from "@/lib/api";
import { devError } from "@/lib/devConsole";
import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "@/lib/safeCallbackUrl";

import Button from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import AuthPasswordField from "./AuthPasswordField";
import AuthRemember from "./AuthRemember";
import AuthShell from "./AuthShell";

/** Board 1B words when credentials are refused. */
export const WRONG_EMAIL_OR_PASSWORD = "Wrong email or password";

/**
 * Only this exact marker (from page 83 after a password change) shows the
 * green line. Free-form words in the address are ignored.
 */
export const PASSWORD_CHANGED_PARAM = "passwordChanged";
export const PASSWORD_CHANGED_VALUE = "1";

function SignInForm() {
  const emailInputId = "admin-signin-email";
  const passwordInputId = "admin-signin-password";
  const rememberInputId = "admin-signin-remember";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const searchParams = useSearchParams();
  const showPasswordChanged =
    searchParams.get(PASSWORD_CHANGED_PARAM) === PASSWORD_CHANGED_VALUE;

  const canSubmit = email.trim().length > 0 && password.length > 0;

  const redirectAfterSignIn = () => {
    const safe = safeAppPathFromCallback(searchParams.get("callbackUrl"));
    window.location.href = safe ?? DEFAULT_POST_LOGIN_PATH;
  };

  const handleSignIn = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit || isLoading) return;
    setIsLoading(true);
    setError("");

    try {
      const outcome = await signInAdmin({
        email,
        password,
        rememberMe,
        directApi: isAdminDirectApiEnabled(),
        nextAuthSignIn: async (provider, options) => {
          const result = await signIn(provider, options);
          return result
            ? { ok: result.ok, error: result.error ?? undefined }
            : undefined;
        },
        directLogin: (credentials) => apiClient.login(credentials),
      });

      if (outcome.ok) {
        redirectAfterSignIn();
        return;
      }
      // Board 1B: show the drawn words for a credentials refusal. Keep other
      // server messages (rate limit) as the server wrote them.
      const message = outcome.error ?? WRONG_EMAIL_OR_PASSWORD;
      setError(
        message === "Invalid email or password"
          ? WRONG_EMAIL_OR_PASSWORD
          : message,
      );
    } catch (err) {
      // Thrown, not answered: the sign-in request got no answer (#5710).
      setError(
        "Not signed in: no answer came back. Check your connection and try again.",
      );
      devError("Sign in error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthShell
      title="Sign in"
      subtitle="Enter your email and password to sign in!"
    >
      <div className="text-left">
        {showPasswordChanged ? (
          <div className="mb-4">
            <Notice tone="confirmation">Password changed</Notice>
          </div>
        ) : null}
        <form onSubmit={handleSignIn} className="flex flex-col gap-6">
          {error ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {error}
            </p>
          ) : null}
          <FormField
            id={emailInputId}
            label="Email"
            name="email"
            type="email"
            value={email}
            autoComplete="username"
            onChange={(event) => setEmail(event.target.value)}
          />
          <AuthPasswordField
            id={passwordInputId}
            label="Password"
            name="password"
            value={password}
            autoComplete="current-password"
            onChange={setPassword}
            state={error === WRONG_EMAIL_OR_PASSWORD ? "invalid" : "default"}
          />
          <div className="flex items-center justify-between gap-3">
            <AuthRemember
              id={rememberInputId}
              checked={rememberMe}
              onChange={setRememberMe}
            />
            <Link
              href="/forgot-password"
              className="font-ggc text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Forgot password?
            </Link>
          </div>
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={!canSubmit || isLoading}
          >
            {isLoading ? "Signing in" : "Sign in"}
          </Button>
        </form>
      </div>
    </AuthShell>
  );
}

/**
 * Page 81 · Sign in (#4333): boards 1A (form), 1B (wrong email or password),
 * 1C (signing in), plus the green Password changed line from page 83.
 */
export default function SignInPage() {
  return (
    <Suspense
      fallback={
        <AuthShell
          title="Sign in"
          subtitle="Enter your email and password to sign in!"
        >
          <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
        </AuthShell>
      }
    >
      <SignInForm />
    </Suspense>
  );
}
