"use client";

import { signOut, useSession } from "next-auth/react";
import { FormEvent, useEffect, useState } from "react";
import toast from "react-hot-toast";

import { ThemeToggleButton } from "@/components/common/ThemeToggleButton";
import Button from "@/components/ui/button/Button";
import Input from "@/components/form/input/InputField";
import Label from "@/components/form/Label";
import { isAdminDirectApiEnabled } from "@/lib/adminDirectApi";
import { performAdminSignOut } from "@/lib/adminSignOut";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

export default function AdminAccountSettingsForm() {
  const { data: session, update } = useSession();
  // The box shows the name the server holds (the last save's answer, else
  // GET /admin/profile's, else the session's until the profile answers)
  // unless the admin has typed. Typed text stays until a save lands, so a
  // slow profile answer can no longer replace it (#5147).
  const [profileName, setProfileName] = useState("");
  const [savedName, setSavedName] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const currentName = savedName ?? (profileName || session?.user?.name || "");
  const username = nameDraft ?? currentName;
  const [nameSaving, setNameSaving] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const profile = await apiClient.getProfile();
        if (!cancelled && profile.username) setProfileName(profile.username);
      } catch {
        // Keep the session name if the profile fetch fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleNameSave(event: FormEvent) {
    event.preventDefault();
    const next = username.trim();
    if (next.length < 2) {
      toast.error("Display name must be at least 2 characters.");
      return;
    }
    setNameSaving(true);
    try {
      const saved = await apiClient.updateProfile({ username: next });
      setSavedName(saved.username);
      setNameDraft(null);
      await update({ name: saved.username });
      toast.success("Display name saved.");
    } catch (error) {
      toast.error(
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
      toast.error("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("New password and confirmation do not match.");
      return;
    }
    setPasswordSaving(true);
    try {
      const result = await apiClient.changePassword({
        currentPassword,
        password: newPassword,
      });
      toast.success(result.message);
      await performAdminSignOut({
        directApi: isAdminDirectApiEnabled(),
        revokeDirectSession: () => apiClient.logoutDirectAdminSession(),
        revokeBffSession: () => apiClient.logoutBffAdminSession(),
        nextAuthSignOut: async () => {
          await signOut({ callbackUrl: "/signin" });
        },
        clearMockSession: () =>
          window.localStorage.removeItem("mock_authenticated"),
        redirectToSignIn: () => {
          window.location.href = "/signin";
        },
      });
    } catch (error) {
      toast.error(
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
    <div className="space-y-6">
      <form
        onSubmit={(event) => void handleNameSave(event)}
        className="rounded-2xl border border-gray-200 p-5 lg:p-6 dark:border-gray-800"
      >
        <h4 className="text-lg font-semibold text-gray-800 dark:text-white/90">
          Display name
        </h4>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Shown in the header. Email stays as the sign-in identity.
        </p>
        <div className="mt-5 max-w-md">
          <Label htmlFor="admin-display-name" required>
            Display name
          </Label>
          <Input
            id="admin-display-name"
            name="username"
            value={username}
            maxLength={80}
            onChange={(event) => setNameDraft(event.target.value)}
            autoComplete="nickname"
          />
        </div>
        <div className="mt-5">
          <Button type="submit" disabled={nameSaving}>
            {nameSaving ? "Saving…" : "Save display name"}
          </Button>
        </div>
      </form>

      <form
        onSubmit={(event) => void handlePasswordSave(event)}
        className="rounded-2xl border border-gray-200 p-5 lg:p-6 dark:border-gray-800"
      >
        <h4 className="text-lg font-semibold text-gray-800 dark:text-white/90">
          Password
        </h4>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Changing your password signs you out of this session.
        </p>
        <div className="mt-5 grid max-w-md gap-4">
          <div>
            <Label htmlFor="admin-current-password" required>
              Current password
            </Label>
            <Input
              id="admin-current-password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="admin-new-password" required>
              New password
            </Label>
            <Input
              id="admin-new-password"
              name="password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="admin-confirm-password" required>
              Confirm new password
            </Label>
            <Input
              id="admin-confirm-password"
              name="passwordConfirmation"
              type="password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </div>
        </div>
        <div className="mt-5">
          <Button type="submit" disabled={passwordSaving}>
            {passwordSaving ? "Updating…" : "Update password"}
          </Button>
        </div>
      </form>

      <div className="rounded-2xl border border-gray-200 p-5 lg:p-6 dark:border-gray-800">
        <h4 className="text-lg font-semibold text-gray-800 dark:text-white/90">
          Appearance
        </h4>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
          Light or dark. This is saved in this browser, not on the account.
        </p>
        <div className="mt-5">
          <ThemeToggleButton />
        </div>
      </div>
    </div>
  );
}
