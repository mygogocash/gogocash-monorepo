"use client";
import { EyeCloseIcon, EyeIcon } from "@/icons";
import Link from "next/link";
import React, { useState } from "react";
import { signIn } from "next-auth/react";
import { useSearchParams } from "next/navigation";
import {
  DEFAULT_POST_LOGIN_PATH,
  safeAppPathFromCallback,
} from "@/lib/safeCallbackUrl";
import { devError } from "@/lib/devConsole";
import AdminBrandMark from "@/components/common/AdminBrandMark";
import { isMockAdminPasswordAllowed } from "@/lib/mockAuthPolicy";
import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { signInAdmin } from "@/lib/adminSignIn";
import { apiClient } from "@/lib/api";
import { SIGN_IN } from "@/redesign/auth/signInStyle";

export default function SignInForm() {
  const emailInputId = "admin-signin-email";
  const passwordInputId = "admin-signin-password";
  const rememberInputId = "admin-signin-remember";
  const [showPassword, setShowPassword] = useState(false);
  const [isChecked, setIsChecked] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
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
    // The page's one main landmark: sign in sits outside the frame, whose
    // <main> every other page shares (#5708, the agent contract).
    <main className={SIGN_IN.main}>
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center pt-6 sm:pt-8">
        <div className="w-full text-center">
          <div className="mb-6 flex justify-center sm:mb-8">
            <AdminBrandMark
              showLabel={false}
              markAlt="GoGoCash"
              markClassName="h-12 w-12 sm:h-14 sm:w-14"
            />
          </div>
          <div className="mb-5 sm:mb-8">
            <h1 className={SIGN_IN.title}>Sign In</h1>
            <p className={SIGN_IN.subtitle}>Use your email and password.</p>
          </div>

          {showMockQuickAccess && (
            <>
              {/* Quick access for internal use */}
              <div className={SIGN_IN.quickBox}>
                <p className={SIGN_IN.quickHead}>Quick access (internal use)</p>
                <button
                  type="button"
                  onClick={handleMockSignIn}
                  disabled={isLoading}
                  className={SIGN_IN.quickButton}
                >
                  Sign in with mock account
                </button>
                <p className={SIGN_IN.quickNote}>admin@gogocash.co / 1234</p>
              </div>

              <div className={SIGN_IN.divider}>
                <p className={SIGN_IN.dividerText}>
                  Or sign in with credentials
                </p>
              </div>
            </>
          )}

          <div className="text-left">
            <form onSubmit={handleSignIn}>
              {error && (
                <div role="alert" className={SIGN_IN.error}>
                  {error}
                </div>
              )}
              <div className="space-y-6">
                <div>
                  <label htmlFor={emailInputId} className={SIGN_IN.label}>
                    Email <span className={SIGN_IN.star}>*</span>{" "}
                  </label>
                  <input
                    className={SIGN_IN.field}
                    id={emailInputId}
                    name="email"
                    placeholder="admin@gogocash.co"
                    type="email"
                    value={email}
                    autoComplete="username"
                    required
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor={passwordInputId} className={SIGN_IN.label}>
                    Password <span className={SIGN_IN.star}>*</span>{" "}
                  </label>
                  <div className="relative">
                    <input
                      className={`${SIGN_IN.field} pr-12`}
                      id={passwordInputId}
                      name="password"
                      type={showPassword ? "text" : "password"}
                      placeholder={
                        showMockQuickAccess ? "Mock: 1234" : "Enter password"
                      }
                      value={password}
                      autoComplete="current-password"
                      required
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className={SIGN_IN.eyeButton}
                      aria-label={
                        showPassword ? "Hide password" : "Show password"
                      }
                    >
                      {showPassword ? (
                        <EyeIcon className={SIGN_IN.eye} />
                      ) : (
                        <EyeCloseIcon className={SIGN_IN.eye} />
                      )}
                    </button>
                  </div>
                </div>
                <div className="flex items-center justify-between">
                  <label htmlFor={rememberInputId} className={SIGN_IN.remember}>
                    <input
                      id={rememberInputId}
                      name="remember"
                      type="checkbox"
                      checked={isChecked}
                      onChange={(e) => setIsChecked(e.target.checked)}
                      className={SIGN_IN.tick}
                    />
                    <span>Keep me logged in</span>
                  </label>
                  <Link href="/forgot-password" className={SIGN_IN.link}>
                    Forgot password?
                  </Link>
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={isLoading}
                    className={SIGN_IN.submit}
                  >
                    {isLoading ? "Signing in..." : "Sign in"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      </div>
    </main>
  );
}
