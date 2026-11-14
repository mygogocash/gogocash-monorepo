"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { signOut, useSession } from "next-auth/react";

import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { performAdminSignOut } from "@/lib/adminSignOut";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import AppearanceToggle from "./AppearanceToggle";
import PageContainer from "../ui/PageContainer";

/**
 * Where a password change sends the admin: the marker page 81 reads
 * (`PASSWORD_CHANGED_PARAM` and `PASSWORD_CHANGED_VALUE` in SignInPage.tsx)
 * to show its green Password changed line.
 */
const PASSWORD_CHANGED_HREF = "/signin?passwordChanged=1";

/** The API's words for an accepted change (user-admin-service.ts). */
const PASSWORD_UPDATED = "Password updated. Please sign in again.";

/**
 * Why the password boxes take no second change after an accepted one: the
 * old password no longer works, so a resend could only be refused (#5147).
 */
const PASSWORD_LOCKED =
  "The password boxes stay locked until you sign in with your new password.";

/** The alert after an unconfirmed sign-out, which also says why the boxes lock. */
const SIGN_OUT_ALERT_ID = "account-password-sign-out";

/** Beside a Save that is off because nothing changed (#5705 P2-18). */
const NO_CHANGES_YET = "No changes yet";
const NAME_HINT_ID = "account-name-no-changes";
const PASSWORD_HINT_ID = "account-password-no-changes";

/** For a sign-out failure that brings no words of the admin client's own. */
const SIGN_OUT_UNFINISHED =
  "Couldn't finish signing out. Check your connection and try again.";

/**
 * The sign-out's own words when the admin client wrote them: its errors carry
 * a status (`apiClient.logoutBffAdminSession`). NextAuth's raw failures, such
 * as "Failed to fetch", get SIGN_OUT_UNFINISHED instead.
 */
function signOutWords(error: unknown): string {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number"
    ? getApiErrorMessage(error, SIGN_OUT_UNFINISHED)
    : SIGN_OUT_UNFINISHED;
}

/**
 * True only when GET /admin/profile and this browser's session name the same
 * admin (#5147, #5051 review L4). Either email missing reads as not the same,
 * so an answer that cannot be matched never fills the name box.
 */
function isThisAdmin(answerEmail: unknown, sessionEmail: unknown): boolean {
  if (typeof answerEmail !== "string" || typeof sessionEmail !== "string") {
    return false;
  }
  const answer = answerEmail.trim().toLowerCase();
  return answer.length > 0 && answer === sessionEmail.trim().toLowerCase();
}

/**
 * Page 83, boards 2A–2C · Account settings (#4335). Three parts that each
 * save on their own; each Save stays off until its part changes. A password
 * change signs out of both sessions and opens sign-in with
 * `/signin?passwordChanged=1` so page 81 can show the green line. A refused
 * change shows the server's words and signs nobody out. If the change is
 * accepted but this browser's sign-out cannot be confirmed, the page says the
 * password was updated, then the sign-out's words, and offers Finish signing
 * out (#5110); the password boxes stay locked from the accepted change on
 * (#5147).
 */
export default function AccountSettingsPage() {
  const { data: session, update } = useSession();
  // The box shows the name the server holds (the last save's answer, else
  // GET /admin/profile's, else the session's until the profile answers)
  // unless the admin has typed. Typed text stays until a save lands, so a
  // slow profile answer can no longer replace it. An answer whose email is
  // not the session's never fills the box (#5147).
  const [profile, setProfile] = useState<{
    username: string;
    email: unknown;
  } | null>(null);
  const profileName =
    profile && isThisAdmin(profile.email, session?.user?.email)
      ? profile.username
      : "";
  const [savedName, setSavedName] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const currentName = savedName ?? (profileName || session?.user?.name || "");
  const username = nameDraft ?? currentName;
  const [nameSaving, setNameSaving] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  // Two submits that arrive before React re-renders both see the old busy
  // state, so each handler also holds a ref while its request runs (#5147).
  const nameInFlight = useRef(false);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const passwordInFlight = useRef(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  // Set when the change was accepted but this browser's sign-out was not
  // confirmed (#5110): the words shown above Finish signing out.
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  // Each unconfirmed sign-out moves focus to Finish signing out: Update
  // password and the busy Finish button are both off by then, so focus
  // would otherwise fall to <body> (#5147). Only focus that is lost or still
  // in the password part moves; an admin typing elsewhere keeps their place.
  const finishSignOutRef = useRef<HTMLButtonElement>(null);
  const passwordSectionRef = useRef<HTMLElement>(null);
  const [signOutFailures, setSignOutFailures] = useState(0);
  // Set when the API accepts a change, and never cleared on this page: the
  // old password no longer works, so the boxes lock and the guard stays held
  // until the admin signs in again (#5147).
  const [passwordChanged, setPasswordChanged] = useState(false);
  // Only an accepted change sets signOutError, so the alert is the reason
  // the locked boxes and Update password point at.
  const lockedReason = signOutError ? SIGN_OUT_ALERT_ID : undefined;

  useEffect(() => {
    if (signOutFailures === 0) return;
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (lost || passwordSectionRef.current?.contains(active)) {
      finishSignOutRef.current?.focus();
    }
  }, [signOutFailures]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const answer = await apiClient.getProfile();
        if (!cancelled && answer.username) {
          setProfile({ username: answer.username, email: answer.email });
        }
      } catch {
        // Keep the session name if the profile fetch fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const nameDirty = username.trim() !== currentName.trim();
  const passwordDirty =
    currentPassword.length > 0 ||
    newPassword.length > 0 ||
    confirmPassword.length > 0;

  const passwordHint = !passwordDirty && !passwordSaving && !passwordChanged;

  async function handleNameSave(event: FormEvent) {
    event.preventDefault();
    if (nameInFlight.current) return;
    const next = username.trim();
    if (next.length < 2) {
      setNameError("Display name must be at least 2 characters.");
      setNameSaved(false);
      return;
    }
    nameInFlight.current = true;
    setNameSaving(true);
    setNameError(null);
    try {
      const saved = await apiClient.updateProfile({ username: next });
      setSavedName(saved.username);
      setNameDraft(null);
      setNameSaved(true);
      // The profile write already succeeded; a session refresh failure must
      // not hide the confirmation or look like the save failed.
      try {
        await update({ name: saved.username });
      } catch {
        /* header name can lag until the next load */
      }
    } catch (error) {
      setNameSaved(false);
      setNameError(
        getApiErrorMessage(
          error,
          "Couldn't save your display name. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      nameInFlight.current = false;
      setNameSaving(false);
    }
  }

  /**
   * Ends this browser's session after an accepted change and opens sign-in
   * with the marker. Safe to repeat: the API ended every older session when it
   * accepted the change (`session_version` + 1), so a retry can only finish the
   * job. A failure keeps the session and says so, beside Finish signing out.
   */
  async function finishSignOut() {
    setSigningOut(true);
    try {
      await performAdminSignOut({
        directApi: isAdminDirectApiEnabled(),
        revokeDirectSession: () => apiClient.logoutDirectAdminSession(),
        revokeBffSession: () => apiClient.logoutBffAdminSession(),
        nextAuthSignOut: async () => {
          await signOut({ callbackUrl: PASSWORD_CHANGED_HREF });
        },
        clearMockSession: () =>
          window.localStorage.removeItem("mock_authenticated"),
        redirectToSignIn: () => {
          window.location.href = PASSWORD_CHANGED_HREF;
        },
      });
    } catch (error) {
      setSignOutError(
        `${PASSWORD_UPDATED} ${signOutWords(error)} ${PASSWORD_LOCKED}`,
      );
      setSignOutFailures((count) => count + 1);
    } finally {
      setSigningOut(false);
    }
  }

  async function handlePasswordSave(event: FormEvent) {
    event.preventDefault();
    if (passwordInFlight.current) return;
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    passwordInFlight.current = true;
    setPasswordSaving(true);
    setPasswordError(null);
    try {
      await apiClient.changePassword({
        currentPassword,
        password: newPassword,
      });
    } catch (error) {
      // 2C: the server's words, and nobody is signed out.
      setPasswordError(
        getApiErrorMessage(
          error,
          "Couldn't update your password. Please try again, or contact an administrator if it continues.",
        ),
      );
      passwordInFlight.current = false;
      setPasswordSaving(false);
      return;
    }
    // The old password no longer works: clear and lock the boxes, and keep
    // the guard held, so nothing resends it (#5147).
    setPasswordChanged(true);
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    await finishSignOut();
    setPasswordSaving(false);
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Account settings"
        icon="settings"
        subtitle="Change your display name, password, or appearance."
      />

      {nameSaved ? (
        <Notice tone="confirmation">Display name saved.</Notice>
      ) : null}

      <section
        aria-labelledby="account-display-name-heading"
        className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5"
      >
        <div className="flex flex-col gap-0.5">
          <h2
            id="account-display-name-heading"
            className="text-ggc-section-title text-ggc-ink m-0 font-bold"
          >
            Display name
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Shown in the header. Email stays as the sign-in identity.
          </p>
        </div>
        <form
          method="post"
          onSubmit={(event) => void handleNameSave(event)}
          className="flex max-w-md flex-col gap-4"
        >
          <FormField
            id="admin-display-name"
            label="Display name"
            name="username"
            value={username}
            maxLength={80}
            autoComplete="nickname"
            onChange={(event) => {
              setNameDraft(event.target.value);
              setNameSaved(false);
              setNameError(null);
            }}
            state={nameError ? "invalid" : "default"}
            help={nameError ?? undefined}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={!nameDirty || nameSaving}
              aria-label="Save display name"
              aria-describedby={nameDirty ? undefined : NAME_HINT_ID}
            >
              {nameSaving ? "Saving…" : "Save display name"}
            </Button>
            {nameDirty ? null : (
              <span
                id={NAME_HINT_ID}
                className="text-ggc-caption text-ggc-ink-muted"
              >
                {NO_CHANGES_YET}
              </span>
            )}
          </div>
        </form>
      </section>

      <section
        ref={passwordSectionRef}
        aria-labelledby="account-password-heading"
        className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5"
      >
        <div className="flex flex-col gap-0.5">
          <h2
            id="account-password-heading"
            className="text-ggc-section-title text-ggc-ink m-0 font-bold"
          >
            Password
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Changing your password signs you out of this session.
          </p>
        </div>
        <form
          method="post"
          onSubmit={(event) => void handlePasswordSave(event)}
          className="flex max-w-md flex-col gap-4"
        >
          <FormField
            id="admin-current-password"
            label="Current password"
            name="currentPassword"
            type="password"
            readOnly={passwordChanged}
            aria-describedby={lockedReason}
            autoComplete="current-password"
            value={currentPassword}
            onChange={(event) => {
              setCurrentPassword(event.target.value);
              setPasswordError(null);
            }}
            state={passwordError ? "invalid" : "default"}
          />
          <FormField
            id="admin-new-password"
            label="New password"
            name="password"
            type="password"
            readOnly={passwordChanged}
            aria-describedby={lockedReason}
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => {
              setNewPassword(event.target.value);
              setPasswordError(null);
            }}
          />
          <FormField
            id="admin-confirm-password"
            label="Confirm new password"
            name="passwordConfirmation"
            type="password"
            readOnly={passwordChanged}
            aria-describedby={lockedReason}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              setPasswordError(null);
            }}
            state={passwordError ? "invalid" : "default"}
            help={passwordError ?? undefined}
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={!passwordDirty || passwordSaving || passwordChanged}
              aria-label="Update password"
              aria-describedby={
                [lockedReason, passwordHint ? PASSWORD_HINT_ID : undefined]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
            >
              {passwordSaving ? "Updating…" : "Update password"}
            </Button>
            {passwordHint ? (
              <span
                id={PASSWORD_HINT_ID}
                className="text-ggc-caption text-ggc-ink-muted"
              >
                {NO_CHANGES_YET}
              </span>
            ) : null}
          </div>
        </form>
        {signOutError ? (
          <div className="flex max-w-md flex-col gap-4">
            <p
              id={SIGN_OUT_ALERT_ID}
              role="alert"
              className="text-ggc-body text-ggc-ink m-0"
            >
              {signOutError}
            </p>
            <div>
              <Button
                ref={finishSignOutRef}
                disabled={signingOut}
                aria-label="Finish signing out"
                onClick={() => void finishSignOut()}
              >
                {signingOut ? "Signing out…" : "Finish signing out"}
              </Button>
            </div>
          </div>
        ) : null}
      </section>

      <section
        aria-labelledby="account-appearance-heading"
        className="rounded-ggc-xl border-ggc-line bg-ggc-surface flex flex-col gap-4 border px-5 py-5"
      >
        <div className="flex flex-col gap-0.5">
          <h2
            id="account-appearance-heading"
            className="text-ggc-section-title text-ggc-ink m-0 font-bold"
          >
            Appearance
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            Light or dark. This is saved in this browser, not on the account.
          </p>
        </div>
        <AppearanceToggle />
      </section>
    </PageContainer>
  );
}
