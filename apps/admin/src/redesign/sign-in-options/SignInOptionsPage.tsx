"use client";

import {
  type AuthPlatform,
  type AuthProviderAvailability,
  type AuthProviderId,
} from "@gogocash/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  authProviderAvailabilityQueryKey,
  getAuthProviderAvailability,
  patchAuthProviderAvailability,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { FrameIcon } from "../frame/frameIcons";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import CountryPicker from "../ui/CountryPicker";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import { useStickyBar } from "../ui/stickyBar";
import Toast, { type ToastMessage } from "../ui/Toast";
import ProviderSwitch from "./ProviderSwitch";
import {
  APPLE_RULE_MESSAGE,
  PLATFORM_LABEL,
  PROVIDER_LABEL,
  SIGN_IN_PLATFORMS,
  SIGN_IN_PROVIDERS,
  cellKey,
  countryNameForCode,
  effectiveAvailability,
  iosRowViolates,
  isProviderSupportedOnPlatform,
  pendingChanges,
  providerUnsupportedReason,
  signInAllCountriesLabel,
  signInCountryOptions,
  switchLabel,
  type CellKey,
} from "./signInModel";
import PageContainer from "../ui/PageContainer";

/**
 * Sign-in options (redesign tab 72, #4264). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=sign-in-options.
 *
 * Same read/write as the classic Social Login matrix: GET/PATCH
 * `/admin/auth-provider-availability`, Super Admin only to save, Guideline 4.8
 * preview on the page and again on the server. Country "" is the base matrix;
 * a selected ISO writes that market's overlay.
 */
export default function SignInOptionsPage() {
  const queryClient = useQueryClient();
  const { apiRole, ready, countrySet } = usePermissions();
  const canEdit = apiRole === "superadmin";

  const countries = useMemo(
    () => signInCountryOptions(countrySet),
    [countrySet],
  );
  const allLabel = useMemo(
    () => signInAllCountriesLabel(countrySet),
    [countrySet],
  );

  const [market, setMarket] = useState("");
  const [pending, setPending] = useState<Map<CellKey, boolean>>(new Map());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const queryKey = authProviderAvailabilityQueryKey(market || undefined);
  const availabilityQuery = useQuery({
    queryKey,
    queryFn: () => getAuthProviderAvailability(market || undefined),
  });

  const stored: AuthProviderAvailability = availabilityQuery.data ?? {};
  const effective = useMemo(
    () => effectiveAvailability(stored, pending),
    [pending, stored],
  );
  const appleBlocksSave = useMemo(() => iosRowViolates(effective), [effective]);
  const countryName = countryNameForCode(market, countries);

  const saveMutation = useMutation({
    mutationFn: () => {
      const changes = pendingChanges(pending);
      return market
        ? patchAuthProviderAvailability(changes, market)
        : patchAuthProviderAvailability(changes);
    },
    onSuccess: (matrix) => {
      queryClient.setQueryData(queryKey, matrix);
      setPending(new Map());
      setSaveError(null);
      setToast({
        title: "Sign-in options saved",
        text: countryName
          ? `${countryName} · the members of this country see the new set`
          : "Base matrix · countries without their own overlay use this set",
      });
    },
    onError: (error) => {
      setSaveError(
        getApiErrorMessage(error, "The sign-in options could not be saved."),
      );
    },
  });

  function selectMarket(code: string) {
    setMarket(code);
    setPending(new Map());
    setSaveError(null);
  }

  function toggleCell(
    platform: AuthPlatform,
    provider: AuthProviderId,
    enabled: boolean,
  ) {
    if (!canEdit) return;
    setSaveError(null);
    setPending((current) => {
      const next = new Map(current);
      const key = cellKey(platform, provider);
      if (stored[platform]?.[provider] === enabled) {
        next.delete(key);
      } else {
        next.set(key, enabled);
      }
      return next;
    });
  }

  function discard() {
    setPending(new Map());
    setSaveError(null);
  }

  let body;
  if (!ready || availabilityQuery.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading sign-in options"
      />
    );
  } else if (availabilityQuery.isError) {
    body = (
      <StateBlock
        variant="error"
        what="sign-in options"
        reason={getApiErrorMessage(
          availabilityQuery.error,
          "the server did not answer.",
        )}
        onRetry={() => void availabilityQuery.refetch()}
      />
    );
  } else {
    body = (
      <>
        {!canEdit ? (
          <Notice tone="rule">
            Read only. Changing sign-in options needs a Super Admin.
          </Notice>
        ) : null}

        {appleBlocksSave ? (
          <p
            role="alert"
            className="text-ggc-body text-ggc-danger border-ggc-danger bg-ggc-danger-soft rounded-ggc-lg m-0 border px-3.5 py-2.5"
          >
            {APPLE_RULE_MESSAGE} Saving is blocked until Sign in with Apple is
            on for iPhone, or the other iPhone sign-ins are off.
          </p>
        ) : null}

        {saveError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger m-0">
            {saveError}
          </p>
        ) : null}

        <div
          tabIndex={0}
          className="border-ggc-line rounded-ggc-xl overflow-x-auto border"
        >
          <table className="font-ggc text-ggc-body text-ggc-ink min-w-full">
            <thead>
              <tr className="border-ggc-line bg-ggc-subtle border-b">
                <th
                  scope="col"
                  className="text-ggc-caption text-ggc-ink-muted px-4 py-3 text-left font-medium"
                >
                  Provider
                </th>
                {SIGN_IN_PLATFORMS.map((platform) => (
                  <th
                    key={platform}
                    scope="col"
                    className="text-ggc-caption text-ggc-ink-muted px-4 py-3 text-left font-medium"
                  >
                    {PLATFORM_LABEL[platform]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {SIGN_IN_PROVIDERS.map((provider) => (
                <tr
                  key={provider}
                  className="border-ggc-line border-b last:border-b-0"
                >
                  <th
                    scope="row"
                    className="text-ggc-ink px-4 py-3.5 text-left font-medium"
                  >
                    <span className="inline-flex items-center gap-2">
                      {/* Each way to sign in has its own icon, named after it
                          (owner, 13 Nov 2026). */}
                      <FrameIcon
                        name={provider}
                        size={18}
                        className="text-ggc-ink-muted shrink-0"
                      />
                      {PROVIDER_LABEL[provider]}
                    </span>
                  </th>
                  {SIGN_IN_PLATFORMS.map((platform) => {
                    const supported = isProviderSupportedOnPlatform(
                      platform,
                      provider,
                    );
                    if (!supported) {
                      return (
                        <td
                          key={platform}
                          className="text-ggc-caption text-ggc-ink-muted px-4 py-3.5 align-top"
                        >
                          <span className="text-ggc-ink-muted font-medium">
                            Not available here
                          </span>
                          <span className="mt-0.5 block max-w-[14rem]">
                            {providerUnsupportedReason(platform, provider)}
                          </span>
                        </td>
                      );
                    }

                    const value = effective.get(cellKey(platform, provider));
                    const label = switchLabel(platform, provider);
                    return (
                      <td key={platform} className="px-4 py-3.5 align-top">
                        <ProviderSwitch
                          label={label}
                          checked={value === true}
                          disabled={!canEdit || saveMutation.isPending}
                          onChange={(checked) =>
                            toggleCell(platform, provider, checked)
                          }
                        />
                        {value === undefined ? (
                          <span className="text-ggc-caption text-ggc-ink-faint mt-1 block">
                            App default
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

        {canEdit && pending.size > 0 ? (
          <SignInUnsavedBar
            changes={pending.size}
            country={countryName}
            saving={saveMutation.isPending}
            saveDisabled={appleBlocksSave}
            onSave={() => {
              if (appleBlocksSave) return;
              saveMutation.mutate();
            }}
            onDiscard={discard}
          />
        ) : null}
      </>
    );
  }

  return (
    <PageContainer width="reading">
      <PageHeader
        title="Sign-in options"
        icon="signIn"
        subtitle="Choose which social sign-ins members see on iPhone, Android, the website and the LINE mini app, country by country."
        actions={
          <CountryPicker
            countries={countries}
            value={market}
            onChange={selectMarket}
            allLabel={allLabel}
          />
        }
      />
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
  );
}

/**
 * Sticky unsaved footer. Mirrors the UnsavedBar kit card, with Save off when
 * the Apple rule blocks the write (board 1C) and "Undo changes" per the page
 * 72 boards. Kit UnsavedBar has no saveDisabled yet (#4351).
 */
function SignInUnsavedBar({
  changes,
  country,
  onSave,
  onDiscard,
  saving,
  saveDisabled,
}: {
  changes: number;
  country?: string;
  onSave: () => void;
  onDiscard: () => void;
  saving: boolean;
  saveDisabled: boolean;
}) {
  const count =
    changes === 1 ? "1 unsaved change" : `${changes} unsaved changes`;
  const barRef = useStickyBar();
  // One row below 768px: "Save" shows, the rest of the name is for screen readers.
  const saveRest = country
    ? ` sign-in options for ${country}`
    : " sign-in options";
  return (
    <section
      ref={barRef}
      aria-label="Unsaved changes"
      className="rounded-ggc-xl bg-ggc-ink font-ggc sticky bottom-[calc(var(--admin-dock-height,0px)+1rem)] z-30 flex flex-wrap items-center gap-3 px-4 py-3 max-md:flex-nowrap max-md:gap-2"
    >
      <p className="text-ggc-body text-ggc-on-accent m-0 flex-auto font-medium tabular-nums max-md:min-w-0 max-md:truncate">
        {count}
      </p>
      <Button variant="secondary" disabled={saving} onClick={onDiscard}>
        Undo changes
      </Button>
      <Button
        disabled={saving || saveDisabled}
        onClick={onSave}
        aria-disabled={saving || saveDisabled}
      >
        {saving ? (
          "Saving…"
        ) : (
          <>
            Save
            <span className="max-md:sr-only">{saveRest}</span>
          </>
        )}
      </Button>
    </section>
  );
}
