"use client";
import React, { useState } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "@/lib/safeCallbackUrl";
import { devError } from "@/lib/devConsole";
import { isMockAdminPasswordAllowed } from "@/lib/mockAuthPolicy";
import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { signInAdmin } from "@/lib/adminSignIn";
import { apiClient } from "@/lib/api";
import { useUserInvalid } from "@/hooks/useUserInvalid";
import AuthAlert from "@/redesign/auth/AuthAlert";
import AuthPasswordField from "@/redesign/auth/AuthPasswordField";
import AuthQuickAccess from "@/redesign/auth/AuthQuickAccess";
import AuthRemember from "@/redesign/auth/AuthRemember";
import AuthShell from "@/redesign/auth/AuthShell";
import Button, { ButtonLink } from "@/redesign/ui/Button";
import FormField from "@/redesign/ui/FormField";

export default function SignInForm() {
  const emailInputId = "admin-signin-email";
  const passwordInputId = "admin-signin-password";
  const rememberInputId = "admin-signin-remember";
  const [isChecked, setIsChecked] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const emailCheck = useUserInvalid();
  const passwordCheck = useUserInvalid();
  const searchParams = useSearchParams();
  /**
   * The same predicate the credentials provider uses to decide whether `1234`
   * is accepted. Asking only "is the API unconfigured?" here offered a button
   * that a production build then refused, with no error to explain it.
   *
   * Each value is read as its own literal so Next inlines it into the client
   * bundle. ALLOW_MOCK_ADMIN_PASSWORD is deliberately server-only and is
   * therefore absent: in that opt-in case the shortcut hides while still
   * working if typed by hand. Failing closed on VISIBILITY is the safe
   * direction — a hidden button that would have worked is a small annoyance, a
   * visible one that cannot is what sent an operator hunting for a broken login.
   */
  const showMockQuickAccess = isMockAdminPasswordAllowed({
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NODE_ENV: process.env.NODE_ENV,
    NEXT_PUBLIC_FIREBASE_STATIC: process.env.NEXT_PUBLIC_FIREBASE_STATIC,
  });

  const redirectAfterSignIn = () => {
    const safe = safeAppPathFromCallback(searchParams.get("callbackUrl"));
    window.location.href = safe ?? DEFAULT_POST_LOGIN_PATH;
  };

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      // Browser direct-to-API auth is hard-disabled in adminDirectApi. Keep the
      // transport argument explicit so a future reviewed exchange cannot be
      // enabled by changing this form or an environment flag alone.
      const outcome = await signInAdmin({
        email,
        password,
        // "Keep me logged in" → 30-day token/session (else 7-day).
        rememberMe: isChecked,
        directApi: isAdminDirectApiEnabled(),
        // Adapter, not a direct reference. NextAuth's signIn is generic over
        // provider type and its SignInResponse carries extra fields, so the
        // two fields the port needs are mapped explicitly.
        nextAuthSignIn: async (provider, options) => {
          const result = await signIn(provider, options);
          // NextAuth reports "no error" as null; the port uses undefined.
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
      setError(outcome.error ?? "Invalid email or password");
    } catch (err) {
      setError("Something went wrong during sign in. Please try again.");
      devError("Sign in error:", err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleMockSignIn = async () => {
    setError("");
    setIsLoading(true);
    try {
      const result = await signIn("credentials", {
        email: "admin@gogocash.co",
        password: "1234",
        redirect: false,
      });
      if (result?.error) {
        setError(
          "Demo sign-in isn't available here. Please sign in with your email and password.",
        );
      } else if (result?.ok) {
        redirectAfterSignIn();
      }
    } catch (err) {
      setError("Something went wrong during sign in. Please try again.");
      devError("Mock sign in error:", err);
    } finally {
      setIsLoading(false);
    }
  };
  return (
    // AuthShell is the page's one main landmark: sign in sits outside the
    // frame, whose <main> every other page shares (#5708, the agent
    // contract). The form draws the redesigned sign-in page's parts, so the
    // two read the same in both themes (#5705; #5807 review round 1).
    <AuthShell title="Sign in" subtitle="Use your email and password.">
      <div className="text-left">
        {showMockQuickAccess ? (
          <AuthQuickAccess onSignIn={handleMockSignIn} disabled={isLoading} />
        ) : null}
        <form onSubmit={handleSignIn} className="flex flex-col gap-6">
          {error ? <AuthAlert>{error}</AuthAlert> : null}
          <FormField
            id={emailInputId}
            label="Email"
            name="email"
            placeholder="admin@gogocash.co"
            type="email"
            value={email}
            autoComplete="username"
            required
            state={emailCheck.invalid ? "invalid" : "default"}
            onBlur={emailCheck.onBlur}
            onChange={(e) => {
              setEmail(e.target.value);
              emailCheck.onChange(e);
            }}
          />
          <AuthPasswordField
            id={passwordInputId}
            label="Password"
            name="password"
            placeholder={showMockQuickAccess ? "Mock: 1234" : "Enter password"}
            value={password}
            autoComplete="current-password"
            required
            state={passwordCheck.invalid ? "invalid" : "default"}
            onBlur={passwordCheck.onBlur}
            onChange={(value, e) => {
              setPassword(value);
              passwordCheck.onChange(e);
            }}
          />
          <div className="flex items-center justify-between gap-3">
            <AuthRemember
              id={rememberInputId}
              label="Keep me logged in"
              checked={isChecked}
              onChange={setIsChecked}
            />
            <ButtonLink href="/forgot-password" variant="text">
              Forgot password?
            </ButtonLink>
          </div>
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={isLoading}
          >
            {isLoading ? "Signing in..." : "Sign in"}
          </Button>
        </form>
      </div>
    </AuthShell>
  );
}
