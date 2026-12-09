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

import { CLOUDFLARE_ACCESS_LOGOUT_PATH } from "@/lib/cloudflareAccessSso";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import AuthAlert from "./AuthAlert";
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
  const ssoError = searchParams.get("sso_error");
  const isNotWhitelistedSso = ssoError === "not_whitelisted";
  const isFailedSso = ssoError === "access_failed";
  const showPasswordBreakGlass = searchParams.get("password") === "1";

  // Sign in is always on (#5705 P2-18): a password manager can fill the boxes
  // without an input event, and a grey button with no words tells the admin
  // nothing. The words come on submit, per field, from what the boxes hold.
  const [attempted, setAttempted] = useState(false);
  const emailMissing = attempted && email.trim().length === 0;
  const passwordMissing = attempted && password.length === 0;

  const redirectAfterSignIn = () => {
    const safe = safeAppPathFromCallback(searchParams.get("callbackUrl"));
    window.location.href = safe ?? DEFAULT_POST_LOGIN_PATH;
  };

  const handleSignIn = async (event: FormEvent) => {
    event.preventDefault();
    if (isLoading) return;
    // Read the boxes themselves: an autofill that fires no input event leaves
    // the state empty while the boxes are full.
    const form = event.currentTarget as HTMLFormElement;
    const typed = new FormData(form);
    const emailValue = String(typed.get("email") ?? email);
    const passwordValue = String(typed.get("password") ?? password);
    setEmail(emailValue);
    setPassword(passwordValue);
    const missing =
      emailValue.trim().length === 0
        ? "email"
        : passwordValue.length === 0
          ? "password"
          : null;
    if (missing) {
      setAttempted(true);
      setError("");
      (form.elements.namedItem(missing) as HTMLElement | null)?.focus();
      return;
    }
    setIsLoading(true);
    setError("");

    try {
      const outcome = await signInAdmin({
        email: emailValue,
        password: passwordValue,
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
      title={isNotWhitelistedSso ? "Access not granted" : "Sign in"}
      subtitle={
        isNotWhitelistedSso
          ? "Only whitelisted admin accounts can open GoGoCash Admin."
          : "Use your email and password."
      }
    >
      <div className="text-left">
        {showPasswordChanged ? (
          <div className="mb-4">
            <Notice tone="confirmation">Password changed</Notice>
          </div>
        ) : null}
        {isNotWhitelistedSso ? (
          <div className="mb-4 flex flex-col gap-3">
            <AuthAlert>
              This Google account is not whitelisted for GoGoCash Admin. Ask a
              Super Admin to grant access, or switch to a whitelisted account.
            </AuthAlert>
            <a
              href={CLOUDFLARE_ACCESS_LOGOUT_PATH}
              className="rounded-ggc-md border-ggc-line-strong text-ggc-ink hover:bg-ggc-hover font-ggc text-ggc-body focus-visible:outline-ggc-focus inline-flex items-center justify-center border px-4 py-2.5 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Switch Google account
            </a>
          </div>
        ) : null}
        {isFailedSso ? (
          <div className="mb-4 flex flex-col gap-3">
            <Notice tone="rule">
              Could not verify your Google or Passkey session. Try again or
              switch accounts.
            </Notice>
            <div className="flex gap-2">
              <a
                href="/api/auth/access-sso"
                className="rounded-ggc-md bg-ggc-accent text-ggc-on-accent font-ggc text-ggc-body focus-visible:outline-ggc-focus inline-flex flex-1 items-center justify-center px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                Retry sign-in
              </a>
              <a
                href={CLOUDFLARE_ACCESS_LOGOUT_PATH}
                className="rounded-ggc-md border-ggc-line-strong text-ggc-ink hover:bg-ggc-hover font-ggc text-ggc-body focus-visible:outline-ggc-focus inline-flex flex-1 items-center justify-center border px-4 py-2 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                Switch account
              </a>
            </div>
          </div>
        ) : null}
        {!isNotWhitelistedSso || showPasswordBreakGlass ? (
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
              state={emailMissing ? "invalid" : "default"}
              help={emailMissing ? "Type your email." : undefined}
            />
            <AuthPasswordField
              id={passwordInputId}
              label="Password"
              name="password"
              value={password}
              autoComplete="current-password"
              onChange={setPassword}
              state={
                passwordMissing || error === WRONG_EMAIL_OR_PASSWORD
                  ? "invalid"
                  : "default"
              }
              help={passwordMissing ? "Type your password." : undefined}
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
              disabled={isLoading}
            >
              {isLoading ? "Signing in" : "Sign in"}
            </Button>
          </form>
        ) : null}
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
        <AuthShell title="Sign in" subtitle="Use your email and password.">
          <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
        </AuthShell>
      }
    >
      <SignInForm />
    </Suspense>
  );
}
