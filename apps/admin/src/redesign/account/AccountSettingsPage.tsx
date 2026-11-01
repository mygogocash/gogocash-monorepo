"use client";

import { FormEvent, useEffect, useState } from "react";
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
import { PASSWORD_CHANGED_HREF } from "./PasswordChangedNotice";

/**
 * Page 83, boards 2A–2C · Account settings (#4335). Three parts that each
 * save on their own; each Save stays off until its part changes. A password
 * change signs out of both sessions and opens sign-in with
 * `/signin?passwordChanged=1` so page 81 can show the green line.
 */
export default function AccountSettingsPage() {
  const { data: session, update } = useSession();
  const [savedName, setSavedName] = useState(session?.user?.name ?? "");
  const [username, setUsername] = useState(session?.user?.name ?? "");
  const [nameSaving, setNameSaving] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const profile = await apiClient.getProfile();
        if (!cancelled && profile.username) {
          setSavedName(profile.username);
          setUsername(profile.username);
        }
      } catch {
        // Keep the session name if the profile fetch fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const nameDirty = username.trim() !== savedName.trim();
  const passwordDirty =
    currentPassword.length > 0 ||
    newPassword.length > 0 ||
    confirmPassword.length > 0;

  async function handleNameSave(event: FormEvent) {
    event.preventDefault();
    const next = username.trim();
    if (next.length < 2) {
      setNameError("Display name must be at least 2 characters.");
      setNameSaved(false);
      return;
    }
    setNameSaving(true);
    setNameError(null);
    try {
      const saved = await apiClient.updateProfile({ username: next });
      setSavedName(saved.username);
      setUsername(saved.username);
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
      setNameSaving(false);
    }
  }

  async function handlePasswordSave(event: FormEvent) {
    event.preventDefault();
    if (newPassword.length < 8) {
      setPasswordError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("New password and confirmation do not match.");
      return;
    }
    setPasswordSaving(true);
    setPasswordError(null);
    try {
      await apiClient.changePassword({
        currentPassword,
        password: newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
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
      setPasswordError(
        getApiErrorMessage(
          error,
          "Couldn't update your password. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setPasswordSaving(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader
        title="Account settings"
        icon="sliders"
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
              setUsername(event.target.value);
              setNameSaved(false);
              setNameError(null);
            }}
            state={nameError ? "invalid" : "default"}
            help={nameError ?? undefined}
          />
          <div>
            <Button
              type="submit"
              disabled={!nameDirty || nameSaving}
              aria-label="Save display name"
            >
              {nameSaving ? "Saving…" : "Save display name"}
            </Button>
          </div>
        </form>
      </section>

      <section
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
          onSubmit={(event) => void handlePasswordSave(event)}
          className="flex max-w-md flex-col gap-4"
        >
          <FormField
            id="admin-current-password"
            label="Current password"
            name="currentPassword"
            type="password"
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
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              setPasswordError(null);
            }}
            state={passwordError ? "invalid" : "default"}
            help={passwordError ?? undefined}
          />
          <div>
            <Button
              type="submit"
              disabled={!passwordDirty || passwordSaving}
              aria-label="Update password"
            >
              {passwordSaving ? "Updating…" : "Update password"}
            </Button>
          </div>
        </form>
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
    </div>
  );
}
