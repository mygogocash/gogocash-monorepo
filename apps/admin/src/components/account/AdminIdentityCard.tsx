"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";

import { apiClient } from "@/lib/api";
import { formatAdminScopeLabel } from "@/lib/rbac/geoScope";
import { fromApiRole, isRole, ROLE_LABELS } from "@/lib/rbac/roles";
import type { AdminProfileResponse } from "@/types/api";

export function formatAdminRoleLabel(role?: string | null): string {
  if (!role) return "—";
  const mapped = fromApiRole(role);
  return isRole(mapped) ? ROLE_LABELS[mapped] : mapped;
}

export default function AdminIdentityCard() {
  const { data: session } = useSession();
  const [profile, setProfile] = useState<AdminProfileResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.getProfile();
        if (!cancelled) setProfile(next);
      } catch {
        // Session fields remain visible if the profile fetch fails.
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
  const initial = name.trim().charAt(0).toUpperCase() || "?";

  return (
    <div className="rounded-2xl border border-gray-200 p-5 lg:p-6 dark:border-gray-800">
      <div className="flex flex-col gap-5 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex min-w-0 flex-1 flex-col items-center gap-6 xl:flex-row">
          <div
            aria-hidden
            className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full border border-gray-200 bg-gray-100 text-xl font-semibold text-gray-700 dark:border-gray-800 dark:bg-white/[0.03] dark:text-gray-200"
          >
            {initial}
          </div>
          <div className="min-w-0 text-center xl:text-left">
            <h4 className="mb-2 text-lg font-semibold text-gray-800 dark:text-white/90">
              {name}
            </h4>
            <p className="text-sm text-gray-500 dark:text-gray-400">{email}</p>
          </div>
        </div>
        <Link
          href="/account-settings"
          className="shadow-theme-xs inline-flex shrink-0 items-center justify-center rounded-full border border-gray-300 bg-white px-4 py-3 text-sm font-medium whitespace-nowrap text-gray-700 hover:bg-gray-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-400 dark:hover:bg-white/[0.03]"
        >
          Account settings
        </Link>
      </div>
      <dl className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2 lg:gap-7">
        <div>
          <dt className="mb-2 text-xs text-gray-500 dark:text-gray-400">
            Role
          </dt>
          <dd className="text-sm font-medium text-gray-800 dark:text-white/90">
            {roleLabel}
          </dd>
        </div>
        <div>
          <dt className="mb-2 text-xs text-gray-500 dark:text-gray-400">
            Markets
          </dt>
          <dd className="text-sm font-medium text-gray-800 dark:text-white/90">
            {markets}
          </dd>
        </div>
      </dl>
      <p className="mt-6 text-sm text-gray-500 dark:text-gray-400">
        Email, role, and markets are assigned on Admin Users. Use Account
        settings to change your display name, password, or appearance.
      </p>
    </div>
  );
}
