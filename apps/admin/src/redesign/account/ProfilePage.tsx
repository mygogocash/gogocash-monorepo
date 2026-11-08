"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";

import { formatAdminRoleLabel } from "@/components/account/AdminIdentityCard";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatAdminScopeLabel } from "@/lib/rbac/geoScope";
import type { AdminProfileResponse } from "@/types/api";

import PageHeader from "../PageHeader";
import { ButtonLink } from "../ui/Button";
import KeyValueList from "../ui/KeyValueList";
import Notice from "../ui/Notice";
import PageContainer from "../ui/PageContainer";

/**
 * Page 83, board 1A · Profile (#4335). The signed-in admin's own identity:
 * display name, email, role and markets. Role and markets are assigned on
 * Admin Users; Account settings changes the display name, password or
 * appearance. Behind `NEXT_PUBLIC_ADMIN_DESIGN_MIX=account`.
 */
export default function ProfilePage() {
  const { data: session } = useSession();
  const [profile, setProfile] = useState<AdminProfileResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.getProfile();
        if (!cancelled) {
          setProfile(next);
          setLoadError(null);
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(
            getApiErrorMessage(
              error,
              "Your profile could not be loaded. Please try again.",
            ),
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const name = profile?.username || session?.user?.name || "—";
  const email = profile?.email || session?.user?.email || "—";
  const roleLabel = formatAdminRoleLabel(
    profile?.role || session?.user?.apiRole || session?.user?.role,
  );
  const markets = formatAdminScopeLabel({
    scope: profile?.scope ?? session?.user?.scope ?? { kind: "hq" },
    countrySet: profile?.countrySet ?? session?.user?.countrySet ?? "all",
  });

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Profile"
        icon="user"
        subtitle="Your signed-in GoGoCash admin identity."
        actions={
          <ButtonLink
            href="/account-settings"
            variant="secondary"
            size="header"
          >
            Account settings
          </ButtonLink>
        }
      />
      {loadError ? <Notice tone="rule">{loadError}</Notice> : null}
      <KeyValueList
        title="Account"
        labelWidth={140}
        parts={[
          {
            items: [
              { label: "Display name", value: name },
              {
                label: "Email",
                value: email,
                copy:
                  email !== "—"
                    ? { text: email, label: "Copy email" }
                    : undefined,
              },
              { label: "Role", value: roleLabel },
              { label: "Markets", value: markets },
            ],
          },
        ]}
      />
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Email, role, and markets are assigned on Admin Users. Use Account
        settings to change your display name, password, or appearance.
      </p>
    </PageContainer>
  );
}
