"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import {
  AUTH_PLATFORMS,
  AUTH_PROVIDER_IDS,
  isProviderSupportedOnPlatform,
  providerUnsupportedReason,
  violatesIosEquivalentLoginRule,
  type AuthPlatform,
  type AuthProviderAvailability,
  type AuthProviderId,
  type PlatformProviderAvailability,
} from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import toast from "react-hot-toast";

import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import Switch from "@/components/form/switch/Switch";
import Button from "@/components/ui/button/Button";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import { usePermissions } from "@/hooks/usePermissions";
import {
  authProviderAvailabilityQueryKey,
  getAuthProviderAvailability,
  patchAuthProviderAvailability,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

const PLATFORM_LABEL: Record<AuthPlatform, string> = {
  ios: "iOS",
  android: "Android",
  web: "Website",
  miniapp: "MiniApp",
};

const PROVIDER_LABEL: Record<AuthProviderId, string> = {
  apple: "Apple",
  google: "Google",
  facebook: "Facebook",
  line: "LINE",
  telegram: "Telegram",
};

type CellKey = `${AuthPlatform}:${AuthProviderId}`;
const cellKey = (platform: AuthPlatform, provider: AuthProviderId): CellKey =>
  `${platform}:${provider}`;

/**
 * Per-platform social login toggles.
 *
 * Three display states, not two. A cell is on, off, or **never configured** — and
 * the third is not cosmetic: the API omits unconfigured cells so each client
 * falls back to its own compiled default, which is what makes the day-one empty
 * matrix a no-op instead of a global removal of social login. Rendering
 * unconfigured as "off" would tell the operator something false about what
 * members currently see.
 */
export default function AuthProviderAvailabilityMatrix({
  market,
}: {
  market?: string;
} = {}) {
  const queryClient = useQueryClient();
  const { apiRole, ready } = usePermissions();
  // The API requires `superadmin`; anything lower gets a 403. Showing a matrix of
  // switches that all fail on save would be worse than showing none. The mock
  // sign-in reads `super_admin`, so the shared helper accepts both spellings.
  const canEdit = isSuperadminApiRole(apiRole);
  const queryKey = authProviderAvailabilityQueryKey(market);

  const [pending, setPending] = useState<Map<CellKey, boolean>>(new Map());

  const availabilityQuery = useQuery({
    queryKey,
    queryFn: () => getAuthProviderAvailability(market),
  });

  const stored: AuthProviderAvailability = availabilityQuery.data ?? {};

  /** Stored value overlaid with unsaved edits — what the switches render from. */
  const effective = useMemo(() => {
    const next = new Map<CellKey, boolean | undefined>();
    for (const platform of AUTH_PLATFORMS) {
      for (const provider of AUTH_PROVIDER_IDS) {
        next.set(cellKey(platform, provider), stored[platform]?.[provider]);
      }
    }
    for (const [key, value] of pending) {
      next.set(key, value);
    }
    return next;
  }, [pending, stored]);

  /**
   * The same rule the API enforces, evaluated live so the operator sees the
   * problem before pressing Save rather than as a 409 afterwards.
   *
   * Only a preview. The API refuses the write regardless — this cannot be the
   * only check, because a client is not an authority.
   */
  const iosWouldViolate = useMemo(() => {
    const row: PlatformProviderAvailability = {};
    for (const provider of AUTH_PROVIDER_IDS) {
      const value = effective.get(cellKey("ios", provider));
      if (typeof value === "boolean") {
        row[provider] = value;
      }
    }
    return violatesIosEquivalentLoginRule(row);
  }, [effective]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const changes = [...pending].map(([key, enabled]) => {
        const [platform, provider] = key.split(":") as [
          AuthPlatform,
          AuthProviderId,
        ];
        return { platform, provider, enabled };
      });
      // Country page must never omit `market`: GET ?market= is resolved
      // overlay; PATCH without it rewrites the base matrix.
      return market
        ? patchAuthProviderAvailability(changes, market)
        : patchAuthProviderAvailability(changes);
    },
    onSuccess: (matrix) => {
      queryClient.setQueryData(queryKey, matrix);
      setPending(new Map());
      toast.success("Social login availability saved");
    },
    onError: (error) => {
      /*
       * A 409 here is not a generic failure — it carries the App Store guideline
       * that refused the write, and that sentence is the only thing that makes
       * the refusal actionable. Surfacing "Something went wrong" would leave the
       * operator retrying the same illegal state.
       */
      toast.error(getApiErrorMessage(error));
    },
  });

  const toggleCell = (
    platform: AuthPlatform,
    provider: AuthProviderId,
    enabled: boolean,
  ) => {
    setPending((current) => {
      const next = new Map(current);
      const key = cellKey(platform, provider);
      // Returning a cell to its stored value drops the edit entirely, so Save
      // sends real changes only and the audit trail stays free of no-ops.
      if (stored[platform]?.[provider] === enabled) {
        next.delete(key);
      } else {
        next.set(key, enabled);
      }
      return next;
    });
  };

  if (availabilityQuery.isLoading || !ready) {
    return <AdminTableSkeleton rows={5} />;
  }

  if (availabilityQuery.isError) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
        Could not load social login availability.{" "}
        {getApiErrorMessage(availabilityQuery.error)}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-600 dark:text-gray-400">
        Turning a provider off hides it on that platform. Turning it on only
        allows it — a platform still shows a provider solely when the shipped
        build supports it, so this can never surface a button that fails.
        {market
          ? ` This overlay is for ${market} only. Saving writes that market; the base matrix stays on Social Login.`
          : null}
      </p>

      {!canEdit ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Read-only: changing social login availability requires the superadmin
          role.
        </div>
      ) : null}

      {iosWouldViolate ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300"
        >
          iOS cannot offer a third-party login service unless Sign in with Apple
          is also enabled (App Store Review Guideline 4.8). Saving this will be
          refused.
        </div>
      ) : null}

      <div className={ADMIN_TABLE_SCROLL_CLASS}>
        <table className="min-w-full text-sm">
          <thead>
            <tr className="border-b border-gray-200 dark:border-gray-800">
              <th className="px-3 py-2 text-left font-medium">Provider</th>
              {AUTH_PLATFORMS.map((platform) => (
                <th key={platform} className="px-3 py-2 text-left font-medium">
                  {PLATFORM_LABEL[platform]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {AUTH_PROVIDER_IDS.map((provider) => (
              <tr
                key={provider}
                className="border-b border-gray-100 dark:border-gray-900"
              >
                <td className="px-3 py-3 font-medium">
                  {PROVIDER_LABEL[provider]}
                </td>
                {AUTH_PLATFORMS.map((platform) => {
                  const supported = isProviderSupportedOnPlatform(
                    platform,
                    provider,
                  );
                  if (!supported) {
                    /*
                     * Deliberately NOT a disabled switch. An off switch invites
                     * the operator to flip it and wonder why nothing happens; the
                     * reason states that the build cannot complete this flow, so
                     * the answer is not "try again" but "ship support first".
                     */
                    return (
                      <td
                        key={platform}
                        className="px-3 py-3 align-top text-xs text-gray-500 dark:text-gray-400"
                      >
                        <span className="font-medium">Not supported</span>
                        <span className="block max-w-[16rem]">
                          {providerUnsupportedReason(platform, provider)}
                        </span>
                      </td>
                    );
                  }

                  const value = effective.get(cellKey(platform, provider));
                  return (
                    <td key={platform} className="px-3 py-3 align-top">
                      <Switch
                        label=""
                        ariaLabel={`${PROVIDER_LABEL[provider]} on ${PLATFORM_LABEL[platform]}`}
                        checked={value === true}
                        disabled={!canEdit || saveMutation.isPending}
                        onChange={(checked) =>
                          toggleCell(platform, provider, checked)
                        }
                      />
                      {value === undefined ? (
                        // Not the same as off, and the operator needs to know:
                        // the app is using its own built-in default here.
                        <span className="mt-1 block text-xs text-gray-500 dark:text-gray-400">
                          Not configured — app default
                        </span>
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center gap-3">
        <Button
          disabled={!canEdit || pending.size === 0 || saveMutation.isPending}
          onClick={() => saveMutation.mutate()}
        >
          {saveMutation.isPending
            ? "Saving…"
            : `Save${pending.size > 0 ? ` (${pending.size})` : ""}`}
        </Button>
        <SecondaryButton
          disabled={pending.size === 0 || saveMutation.isPending}
          onClick={() => setPending(new Map())}
        >
          Discard changes
        </SecondaryButton>
      </div>
    </div>
  );
}
