"use client";

import Link from "next/link";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import toast from "react-hot-toast";

import {
  APP_CHROME_LAUNCH_SEED,
  COMPILED_DEFAULT_APP_CHROME,
  WITHDRAW_MARKETS,
  resolveCustomerShell,
  type AppChromeFeatureBadge,
  type AppChromeFeatureBadges,
  type BottomNav4Destination,
  type CustomerShell,
  type GolinkFeatureState,
  type HiddenLiveFeatureState,
  type MobileNavDensity,
  type QuestFeatureState,
  type ResolvedAppChrome,
  type WithdrawMarket,
} from "@gogocash/contracts";

import NoData from "@/components/common/NoData";
import { countryCodeToFlagEmoji } from "@/data/feeCountrySelectOptions";
import apiClient, {
  type AppChromeView,
  type ProductAccessMode,
  type ProductAccessProduct,
  type ProductAccessView,
} from "@/lib/api";
import { gatedFeatureCustomerCopy } from "@/lib/customerFeatureVisibility";
import { formatDateTime } from "@/lib/dateFormat";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { marketDisplayName, orderedMarketCodes } from "@/lib/marketFilter";

type Draft = {
  golink: GolinkFeatureState;
  quest: QuestFeatureState;
  gogopass: HiddenLiveFeatureState;
  gototrack: HiddenLiveFeatureState;
  referral: HiddenLiveFeatureState;
  credit_score: HiddenLiveFeatureState;
  missing_order: HiddenLiveFeatureState;
  spend: HiddenLiveFeatureState;
  compare: HiddenLiveFeatureState;
  onboarding: HiddenLiveFeatureState;
  welcome_v2: HiddenLiveFeatureState;
  chat: HiddenLiveFeatureState;
  support_chat: HiddenLiveFeatureState;
  badges: AppChromeFeatureBadges;
  bottom_nav_4: BottomNav4Destination;
  density: MobileNavDensity;
  shell: CustomerShell;
};

/**
 * Null-safe on purpose: an API deployed before `customer.shell` existed sends
 * no `customer` block, and the panel must still render (as Current) rather
 * than crash.
 */
function savedShell(chrome: ResolvedAppChrome): CustomerShell {
  return resolveCustomerShell(
    (chrome as { customer?: { shell?: unknown } }).customer?.shell,
  );
}

function chromeToDraft(chrome: ResolvedAppChrome): Draft {
  return {
    golink: chrome.features.golink,
    quest: chrome.features.quest,
    gogopass: chrome.features.gogopass,
    gototrack: chrome.features.gototrack,
    referral: chrome.features.referral,
    credit_score: chrome.features.credit_score,
    missing_order: chrome.features.missing_order,
    spend: chrome.features.spend,
    compare: chrome.features.compare,
    onboarding: chrome.features.onboarding,
    welcome_v2: chrome.features.welcome_v2,
    chat: chrome.features.chat,
    support_chat: chrome.features.support_chat,
    badges: { ...chrome.feature_badges },
    bottom_nav_4: chrome.bottom_nav_4,
    density: chrome.mobile.density,
    shell: savedShell(chrome),
  };
}

function BetaBadgeCheckbox({
  checked,
  disabled,
  legend,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  legend: string;
  onChange: (next: AppChromeFeatureBadge) => void;
}) {
  return (
    <label
      className={`text-head-sm mb-4 flex items-start gap-3 ${
        disabled
          ? "cursor-not-allowed text-gray-400 dark:text-gray-400"
          : "cursor-pointer text-gray-800 dark:text-gray-300"
      }`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        className="mt-0.5"
        aria-label={`${legend} Beta badge`}
        onChange={(event) => onChange(event.target.checked ? "beta" : "none")}
      />
      <span>
        <span className="font-medium">Show Beta badge</span>
        <span className="text-head-sm-desc mt-0.5 block text-gray-600 dark:text-gray-400">
          Profile row only. Needs this feature On (Live).
        </span>
      </span>
    </label>
  );
}

const HIDDEN_LIVE_OPTIONS = [
  ["hidden", "Off"],
  ["live", "On"],
] as const;

const CUSTOMER_SHELL_OPTIONS = [
  ["legacy", "Current"],
  ["v2", "2.0"],
] as const;

function HiddenLiveRadios(props: {
  name: string;
  legend: string;
  value: HiddenLiveFeatureState;
  onChange: (next: HiddenLiveFeatureState) => void;
}) {
  return <ChoiceRadios {...props} options={HIDDEN_LIVE_OPTIONS} />;
}

function ChoiceRadios<T extends string>({
  name,
  legend,
  value,
  options,
  onChange,
}: {
  name: string;
  legend: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (next: T) => void;
}) {
  return (
    <fieldset className="mb-4">
      <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
        {legend}
      </legend>
      <div
        role="radiogroup"
        aria-label={legend}
        className="flex flex-wrap gap-2"
      >
        {options.map(([next, label]) => (
          <label
            key={next}
            className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${
              value === next
                ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                : "border-gray-200 dark:border-gray-800"
            }`}
          >
            <input
              type="radio"
              name={name}
              value={next}
              checked={value === next}
              className="mr-2"
              onChange={() => onChange(next)}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const WHO_MODES: ReadonlyArray<{ value: ProductAccessMode; label: string }> = [
  { value: "off", label: "Off" },
  { value: "allowlist", label: "Allowlist" },
  { value: "everyone", label: "Everyone" },
];

function GatedFeatureBlock({
  name,
  legend,
  value,
  onChange,
  whoMode,
  grantCount,
  apiBrakeClosed,
  whoBusy,
  onWho,
}: {
  name: string;
  legend: string;
  value: HiddenLiveFeatureState;
  onChange: (next: HiddenLiveFeatureState) => void;
  whoMode: ProductAccessMode;
  grantCount: number;
  apiBrakeClosed?: boolean;
  whoBusy: boolean;
  onWho: (mode: ProductAccessMode) => void;
}) {
  const copy = gatedFeatureCustomerCopy({
    productLabel: legend,
    countryLive: value === "live",
    mode: whoMode,
    grantCount,
    apiBrakeClosed,
  });
  const toneClass =
    copy.tone === "warn"
      ? "text-amber-800 dark:text-amber-300"
      : "text-gray-500 dark:text-gray-400";
  return (
    <div className="mb-6">
      <HiddenLiveRadios
        legend={legend}
        name={name}
        onChange={onChange}
        value={value}
      />
      <p className={`mb-3 text-xs ${toneClass}`}>{copy.message}</p>
      <fieldset className="mb-2">
        <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
          Who can use {legend}
        </legend>
        <div
          role="radiogroup"
          aria-label={`${legend} who can use it`}
          className="flex flex-wrap gap-2"
        >
          {WHO_MODES.map((option) => (
            <label
              key={option.value}
              className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${
                whoMode === option.value
                  ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                  : "border-gray-200 dark:border-gray-800"
              }`}
            >
              <input
                type="radio"
                name={`${name}-who`}
                value={option.value}
                checked={whoMode === option.value}
                disabled={whoBusy}
                className="mr-2"
                onChange={() => onWho(option.value)}
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Country On/Off is this market. Who applies to every country.{" "}
        <Link className="text-brand-500" href="/product-access">
          Allowlist people
        </Link>
        .
      </p>
    </div>
  );
}

function MenuSaveBar({
  dirty,
  saving,
  selected,
  view,
  onSave,
}: {
  dirty: boolean;
  saving: boolean;
  selected: WithdrawMarket;
  view: AppChromeView;
  onSave: () => void;
}) {
  return (
    <div
      className={`sticky bottom-[calc(5.75rem+env(safe-area-inset-bottom,0px))] z-30 my-4 flex flex-wrap items-center gap-4 rounded-xl border p-3 lg:bottom-4 ${
        dirty
          ? "border-brand-300 dark:border-brand-500/40 bg-white/95 shadow-lg dark:bg-white/[0.03]"
          : "border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]"
      }`}
    >
      <button
        type="button"
        onClick={onSave}
        disabled={!dirty || saving}
        className="bg-brand-500 rounded-lg px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
      >
        {saving ? "Saving…" : "Save"}
      </button>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        {dirty
          ? `Unsaved ${marketDisplayName(selected)} menu. Customers do not see these radios until Save.`
          : provenance(view, selected)}
      </p>
    </div>
  );
}

function provenance(view: AppChromeView, market: WithdrawMarket): string {
  const rows = view.recorded.filter((row) => row.market === market);
  const newest = [...rows].sort((a, b) =>
    String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")),
  )[0];
  if (newest) {
    return `last set by ${newest.updated_by ?? "unknown"} · ${formatDateTime(
      newest.updated_at,
    )}`;
  }
  if (APP_CHROME_LAUNCH_SEED[market]) {
    return `launch seed — 4th tab ${APP_CHROME_LAUNCH_SEED[market]} until saved`;
  }
  return "default — compiled Thailand app";
}

function PhonePreview({ draft }: { draft: Draft }) {
  const compact = draft.density === 3;
  const fourth =
    compact || draft.bottom_nav_4 === "hidden"
      ? null
      : draft.bottom_nav_4 === "quest"
        ? { icon: "🏆", label: "Quest" }
        : { icon: "♥", label: "Fav" };
  const golink =
    compact || draft.golink === "hidden"
      ? null
      : {
          icon: "⛓",
          label: draft.golink === "coming_soon" ? "Soon" : "GoGoLink",
        };
  const tabs = [
    { icon: "⌂", label: "Home" },
    ...(golink ? [golink] : []),
    { icon: "◎", label: "Wallet", wallet: true },
    ...(fourth ? [fourth] : []),
    { icon: "☺", label: "Me" },
  ];
  return (
    <div
      aria-hidden="true"
      className="rounded-[28px] border border-gray-200 bg-gray-50 p-3 dark:border-gray-800 dark:bg-white/[0.02]"
    >
      <div className="flex items-end justify-around rounded-2xl bg-gray-950 px-2 py-2.5 text-white">
        {tabs.map((tab) => (
          <div
            key={tab.label}
            className="flex min-w-0 flex-1 flex-col items-center gap-0.5"
          >
            <span
              className={`flex h-8 w-8 items-center justify-center text-sm ${
                "wallet" in tab && tab.wallet
                  ? "rounded-full bg-emerald-400 text-gray-950" // dark-ok: mint Wallet pip on the always-dark phone mock
                  : "text-white/90"
              }`}
            >
              {tab.icon}
            </span>
            <span className="max-w-full truncate text-[10px] leading-tight text-white/80">
              {tab.label}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function DesktopPreview({ questOn }: { questOn: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="rounded-xl border border-gray-200 bg-white px-3 py-2 dark:border-gray-800 dark:bg-white/[0.02]"
    >
      <div className="flex items-center justify-between gap-3 text-xs text-gray-700 dark:text-gray-300">
        <span className="font-semibold">GoGoCash</span>
        <span className="flex-1 rounded-md bg-gray-100 px-2 py-1 text-gray-400 dark:bg-white/[0.04]">
          search
        </span>
        {questOn ? (
          <span className="rounded-full bg-gray-950 px-2 py-1 text-[10px] text-white">
            🏆 Quest
          </span>
        ) : (
          <span className="text-gray-400">no Quest pill</span>
        )}
        <span>☺</span>
        <span>🌐</span>
      </div>
    </div>
  );
}

export default function AppMenuPanel({
  lockedMarket,
}: {
  lockedMarket?: WithdrawMarket;
} = {}) {
  const [view, setView] = useState<AppChromeView | null>(null);
  const [loading, setLoading] = useState(true);
  const [picked, setPicked] = useState<WithdrawMarket>(lockedMarket ?? "TH");
  const selected = lockedMarket ?? picked;
  const [draft, setDraft] = useState<Draft>(
    chromeToDraft(COMPILED_DEFAULT_APP_CHROME),
  );
  const [draftKey, setDraftKey] = useState<{
    market: WithdrawMarket;
    view: AppChromeView | null;
  }>({ market: "TH", view: null });
  const [saving, setSaving] = useState(false);
  const [access, setAccess] = useState<ProductAccessView | null>(null);
  const [whoBusy, setWhoBusy] = useState(false);

  if (view !== draftKey.view || selected !== draftKey.market) {
    setDraftKey({ market: selected, view });
    if (view) {
      setDraft(
        chromeToDraft(view.chrome[selected] ?? COMPILED_DEFAULT_APP_CHROME),
      );
    }
  }

  const applyFailure = useCallback((error: unknown) => {
    devError("app chrome load failed", error);
    setView(null);
    toast.error(getApiErrorMessage(error));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const nextView = await apiClient.getAppChrome();
      setView(nextView);
      const nextAccess = await apiClient.getProductAccess().catch(() => null);
      setAccess(nextAccess);
    } catch (error) {
      applyFailure(error);
    } finally {
      setLoading(false);
    }
  }, [applyFailure]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await apiClient.getAppChrome();
        if (!cancelled) setView(next);
        const nextAccess = await apiClient.getProductAccess().catch(() => null);
        if (!cancelled) setAccess(nextAccess);
      } catch (error) {
        if (!cancelled) applyFailure(error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyFailure]);

  const setWho = useCallback(
    async (product: ProductAccessProduct, mode: ProductAccessMode) => {
      setWhoBusy(true);
      try {
        await apiClient.updateProductAccessMode(product, mode);
        const label = product === "spend" ? "GoGoSpend" : "GoGoCompare";
        toast.success(`${label} is now ${mode}.`);
        setAccess(await apiClient.getProductAccess());
      } catch (error) {
        toast.error(getApiErrorMessage(error));
      } finally {
        setWhoBusy(false);
      }
    },
    [],
  );

  const saved = view?.chrome[selected];
  const dirty =
    view !== null &&
    saved !== undefined &&
    (draft.bottom_nav_4 !== saved.bottom_nav_4 ||
      draft.golink !== saved.features.golink ||
      draft.quest !== saved.features.quest ||
      draft.gogopass !== saved.features.gogopass ||
      draft.gototrack !== saved.features.gototrack ||
      draft.referral !== saved.features.referral ||
      draft.credit_score !== saved.features.credit_score ||
      draft.missing_order !== saved.features.missing_order ||
      draft.spend !== saved.features.spend ||
      draft.compare !== saved.features.compare ||
      draft.onboarding !== saved.features.onboarding ||
      draft.welcome_v2 !== saved.features.welcome_v2 ||
      draft.chat !== saved.features.chat ||
      draft.support_chat !== saved.features.support_chat ||
      draft.badges.golink !== saved.feature_badges.golink ||
      draft.badges.quest !== saved.feature_badges.quest ||
      draft.badges.gogopass !== saved.feature_badges.gogopass ||
      draft.badges.gototrack !== saved.feature_badges.gototrack ||
      draft.badges.referral !== saved.feature_badges.referral ||
      draft.badges.credit_score !== saved.feature_badges.credit_score ||
      draft.badges.missing_order !== saved.feature_badges.missing_order ||
      draft.badges.spend !== saved.feature_badges.spend ||
      draft.badges.compare !== saved.feature_badges.compare ||
      draft.badges.onboarding !== saved.feature_badges.onboarding ||
      draft.badges.welcome_v2 !== saved.feature_badges.welcome_v2 ||
      draft.density !== saved.mobile.density ||
      draft.shell !== savedShell(saved));
  const questTabLocked = draft.quest === "hidden";

  const countryButtons = useMemo(() => {
    const codes = view
      ? orderedMarketCodes(Object.keys(view.chrome))
      : [...WITHDRAW_MARKETS];
    return codes.map((market) => ({
      market,
      label: marketDisplayName(market),
      flag: countryCodeToFlagEmoji(market),
      destination: view?.chrome[market]?.bottom_nav_4 ?? "quest",
      density: view?.chrome[market]?.mobile.density ?? 5,
    }));
  }, [view]);

  const save = useCallback(async () => {
    if (!dirty || !saved) return;
    const nextTab =
      questTabLocked && draft.bottom_nav_4 === "quest"
        ? "hidden"
        : draft.bottom_nav_4;
    setSaving(true);
    try {
      const next = await apiClient.updateAppChrome({
        market: selected,
        bottom_nav_4: nextTab,
        features: {
          golink: draft.golink,
          quest: draft.quest,
          gogopass: draft.gogopass,
          gototrack: draft.gototrack,
          referral: draft.referral,
          credit_score: draft.credit_score,
          missing_order: draft.missing_order,
          spend: draft.spend,
          compare: draft.compare,
          onboarding: draft.onboarding,
          welcome_v2: draft.welcome_v2,
          chat: draft.chat,
          support_chat: draft.support_chat,
        },
        feature_badges: {
          golink: draft.golink === "live" ? draft.badges.golink : "none",
          quest: draft.quest === "live" ? draft.badges.quest : "none",
          gogopass: draft.gogopass === "live" ? draft.badges.gogopass : "none",
          gototrack:
            draft.gototrack === "live" ? draft.badges.gototrack : "none",
          referral: draft.referral === "live" ? draft.badges.referral : "none",
          credit_score:
            draft.credit_score === "live" ? draft.badges.credit_score : "none",
          missing_order:
            draft.missing_order === "live"
              ? draft.badges.missing_order
              : "none",
          spend: draft.spend === "live" ? draft.badges.spend : "none",
          compare: draft.compare === "live" ? draft.badges.compare : "none",
          onboarding:
            draft.onboarding === "live" ? draft.badges.onboarding : "none",
          welcome_v2:
            draft.welcome_v2 === "live" ? draft.badges.welcome_v2 : "none",
        },
        mobile_density: draft.density,
        customer_shell: draft.shell,
      });
      setView(next);
      toast.success(`${marketDisplayName(selected)} menu updated`);
    } catch (error) {
      devError("app chrome save failed", error);
      toast.error(getApiErrorMessage(error));
      await load();
    } finally {
      setSaving(false);
    }
  }, [dirty, draft, load, questTabLocked, saved, selected]);

  if (loading && !view) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Loading app menu…
        </p>
      </div>
    );
  }

  if (!view) {
    return (
      <div className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <NoData title="Could not read app menu">
          The current chrome is unknown. Retry, and escalate if this persists.
        </NoData>
        <button
          type="button"
          onClick={() => void load()}
          className="bg-brand-500 mt-4 rounded-lg px-4 py-2 text-sm font-medium text-white"
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div
      className={
        lockedMarket
          ? undefined
          : "grid gap-6 lg:grid-cols-[220px_minmax(0,1fr)]"
      }
    >
      {lockedMarket ? null : (
        <aside className="rounded-2xl border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-white/[0.03]">
          <p className="px-2 pb-2 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
            Countries
          </p>
          <ul className="space-y-1">
            {countryButtons.map((country) => {
              const active = country.market === selected;
              return (
                <li key={country.market}>
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    onClick={() => setPicked(country.market)}
                    className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm ${
                      active
                        ? "bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-300"
                        : "text-gray-700 hover:bg-gray-50 dark:text-gray-300 dark:hover:bg-white/[0.04]"
                    }`}
                  >
                    <span>
                      <span className="mr-2" aria-hidden="true">
                        {country.flag}
                      </span>
                      {country.label}
                    </span>
                    <span className="text-xs text-gray-400 capitalize">
                      {country.density} · {country.destination}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
      )}

      <section className="rounded-2xl border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
          {countryCodeToFlagEmoji(selected)} {marketDisplayName(selected)}
        </h2>
        <p className="mt-1 mb-6 text-sm text-gray-500 dark:text-gray-400">
          Country default for the phone bar. Members can still pick 3 or 5 tabs
          in Account Settings. This does not start a campaign or pause payouts.
          Home, Wallet, and Profile stay locked.
        </p>

        <h3 className="mb-3 text-sm font-medium text-gray-800 dark:text-gray-200">
          Features available
        </h3>
        <p className="mb-4 text-xs text-gray-500 dark:text-gray-400">
          These radios decide what the customer app shows in this country. Home,
          Wallet, and Profile never move. GoGoSpend and GoGoCompare also need
          Who below — country On plus who Off is nobody.
        </p>
        <fieldset className="mb-4">
          <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
            GoGoLink
          </legend>
          <div
            role="radiogroup"
            aria-label="GoGoLink"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                ["hidden", "Off"],
                ["coming_soon", "Soon"],
                ["live", "Live"],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${
                  draft.golink === value
                    ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                    : "border-gray-200 dark:border-gray-800"
                }`}
              >
                <input
                  type="radio"
                  name="golink"
                  value={value}
                  checked={draft.golink === value}
                  className="mr-2"
                  onChange={() =>
                    setDraft((current) => ({ ...current, golink: value }))
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <BetaBadgeCheckbox
          checked={draft.badges.golink === "beta"}
          disabled={draft.golink !== "live"}
          legend="GoGoLink"
          onChange={(golink) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, golink },
            }))
          }
        />
        <fieldset className="mb-6">
          <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
            GoGoQuest
          </legend>
          <div
            role="radiogroup"
            aria-label="GoGoQuest"
            className="flex flex-wrap gap-2"
          >
            {(
              [
                ["hidden", "Off"],
                ["live", "On"],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className={`cursor-pointer rounded-lg border px-3 py-2 text-sm ${
                  draft.quest === value
                    ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                    : "border-gray-200 dark:border-gray-800"
                }`}
              >
                <input
                  type="radio"
                  name="quest"
                  value={value}
                  checked={draft.quest === value}
                  className="mr-2"
                  onChange={() =>
                    setDraft((current) => ({
                      ...current,
                      quest: value,
                      bottom_nav_4:
                        value === "hidden" && current.bottom_nav_4 === "quest"
                          ? "hidden"
                          : current.bottom_nav_4,
                    }))
                  }
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <BetaBadgeCheckbox
          checked={draft.badges.quest === "beta"}
          disabled={draft.quest !== "live"}
          legend="GoGoQuest"
          onChange={(quest) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, quest },
            }))
          }
        />
        <HiddenLiveRadios
          name="gogopass"
          legend="GoGoPass"
          value={draft.gogopass}
          onChange={(gogopass) =>
            setDraft((current) => ({ ...current, gogopass }))
          }
        />
        <BetaBadgeCheckbox
          checked={draft.badges.gogopass === "beta"}
          disabled={draft.gogopass !== "live"}
          legend="GoGoPass"
          onChange={(gogopass) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, gogopass },
            }))
          }
        />
        <HiddenLiveRadios
          name="gototrack"
          legend="GoGoTrack"
          value={draft.gototrack}
          onChange={(gototrack) =>
            setDraft((current) => ({ ...current, gototrack }))
          }
        />
        <BetaBadgeCheckbox
          checked={draft.badges.gototrack === "beta"}
          disabled={draft.gototrack !== "live"}
          legend="GoGoTrack"
          onChange={(gototrack) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, gototrack },
            }))
          }
        />
        <HiddenLiveRadios
          name="referral"
          legend="Referral reward"
          value={draft.referral}
          onChange={(referral) =>
            setDraft((current) => ({ ...current, referral }))
          }
        />
        <BetaBadgeCheckbox
          checked={draft.badges.referral === "beta"}
          disabled={draft.referral !== "live"}
          legend="Referral reward"
          onChange={(referral) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, referral },
            }))
          }
        />
        <HiddenLiveRadios
          name="credit_score"
          legend="Credit score"
          value={draft.credit_score}
          onChange={(credit_score) =>
            setDraft((current) => ({ ...current, credit_score }))
          }
        />
        <BetaBadgeCheckbox
          checked={draft.badges.credit_score === "beta"}
          disabled={draft.credit_score !== "live"}
          legend="Credit score"
          onChange={(credit_score) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, credit_score },
            }))
          }
        />
        <HiddenLiveRadios
          name="missing_order"
          legend="Missing-order evidence"
          value={draft.missing_order}
          onChange={(missing_order) =>
            setDraft((current) => ({ ...current, missing_order }))
          }
        />
        <BetaBadgeCheckbox
          checked={draft.badges.missing_order === "beta"}
          disabled={draft.missing_order !== "live"}
          legend="Missing-order evidence"
          onChange={(missing_order) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, missing_order },
            }))
          }
        />
        <HiddenLiveRadios
          name="onboarding"
          legend="First-launch onboarding"
          value={draft.onboarding}
          onChange={(onboarding) =>
            setDraft((current) => ({ ...current, onboarding }))
          }
        />
        <p className="text-head-sm-desc -mt-3 text-gray-600 dark:text-gray-400">
          The welcome tour a brand-new install sees once, before it signs in.
          Off means straight to Home. It never interrupts a signed-in member, an
          invite link, or a deep link into any other screen. No Beta pill — the
          tour has no Profile row to put one on.
        </p>
        <HiddenLiveRadios
          name="welcome_v2"
          legend="Welcome 2.0"
          value={draft.welcome_v2}
          onChange={(welcome_v2) =>
            setDraft((current) => ({ ...current, welcome_v2 }))
          }
        />
        <p className="text-head-sm-desc -mt-3 mb-4 text-gray-600 dark:text-gray-400">
          The new Welcome screens, merged log in or sign up, the “You’re in”
          screen, guest Home cards, and the push prompt after a first shop.
          Shows only on the 2.0 app design. The Welcome screens also need
          First-launch onboarding On. No Beta pill.
        </p>
        <GatedFeatureBlock
          name="spend"
          legend="GoGoSpend"
          value={draft.spend}
          onChange={(spend) => setDraft((current) => ({ ...current, spend }))}
          whoMode={access?.spend.mode ?? "off"}
          grantCount={access?.spend.grant_count ?? 0}
          whoBusy={whoBusy}
          onWho={(mode) => {
            void setWho("spend", mode);
          }}
        />
        <BetaBadgeCheckbox
          checked={draft.badges.spend === "beta"}
          disabled={draft.spend !== "live"}
          legend="GoGoSpend"
          onChange={(spend) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, spend },
            }))
          }
        />
        <GatedFeatureBlock
          name="compare"
          legend="GoGoCompare"
          value={draft.compare}
          onChange={(compare) =>
            setDraft((current) => ({ ...current, compare }))
          }
          whoMode={access?.compare.mode ?? "off"}
          grantCount={access?.compare.grant_count ?? 0}
          apiBrakeClosed={access ? !access.compare.api_brake_on : true}
          whoBusy={whoBusy}
          onWho={(mode) => {
            void setWho("compare", mode);
          }}
        />
        <BetaBadgeCheckbox
          checked={draft.badges.compare === "beta"}
          disabled={draft.compare !== "live"}
          legend="GoGoCompare"
          onChange={(compare) =>
            setDraft((current) => ({
              ...current,
              badges: { ...current.badges, compare },
            }))
          }
        />
        <HiddenLiveRadios
          name="chat"
          legend="Messages"
          value={draft.chat}
          onChange={(chat) => setDraft((current) => ({ ...current, chat }))}
        />
        <p className="text-head-sm-desc -mt-3 mb-4 text-gray-600 dark:text-gray-400">
          The Messages segment of the Activity tab (GoGoCash updates) and its
          unread badge. Off keeps the Activity tab as it is today. Only builds
          that ship Messages show it. No Beta pill — there is no Profile row.
        </p>
        <HiddenLiveRadios
          name="support_chat"
          legend="Support chat"
          value={draft.support_chat}
          onChange={(support_chat) =>
            setDraft((current) => ({ ...current, support_chat }))
          }
        />
        <p className="text-head-sm-desc -mt-3 mb-4 text-gray-600 dark:text-gray-400">
          The Support row in Messages and the in-app support chat it opens.
          Needs Messages On. Only builds that ship support chat show it.
        </p>
        <MenuSaveBar
          dirty={dirty}
          saving={saving}
          selected={selected}
          view={view}
          onSave={() => {
            void save();
          }}
        />
        <p className="mb-6 text-xs text-gray-500 dark:text-gray-400">
          Favorites always stays in Profile. A store kill switch still hides a
          product in every country even if this page says On. Admin On cannot
          invent a binary the current build does not ship.
        </p>

        <h3 className="mb-3 text-sm font-medium text-gray-800 dark:text-gray-200">
          How it shows
        </h3>
        <ChoiceRadios
          name="customer_shell"
          legend="App design"
          value={draft.shell}
          options={CUSTOMER_SHELL_OPTIONS}
          onChange={(shell) => setDraft((current) => ({ ...current, shell }))}
        />
        <p className="text-head-sm-desc -mt-3 mb-6 text-gray-600 dark:text-gray-400">
          Which customer app this country opens on, from the very first launch,
          before anyone answers the privacy prompt. Missing or unreadable means
          Current.
        </p>
        <fieldset className="mb-6">
          <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
            Default phone bar
          </legend>
          <div
            role="radiogroup"
            aria-label="Default phone bar"
            className="space-y-2"
          >
            {(
              [
                [
                  5,
                  "5 tabs",
                  "Home · GoGoLink · Wallet · 4th tab · Profile. Wallet stays in the middle.",
                ],
                [
                  3,
                  "3 tabs",
                  "Home · Wallet · Profile. GoGoLink and the 4th tab stay off the bar.",
                ],
              ] as const
            ).map(([value, label, hint]) => (
              <label
                key={value}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border px-4 py-3 ${
                  draft.density === value
                    ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                    : "border-gray-200 dark:border-gray-800"
                }`}
              >
                <input
                  type="radio"
                  name="mobile_density"
                  value={value}
                  checked={draft.density === value}
                  className="mt-1"
                  onChange={() =>
                    setDraft((current) => ({ ...current, density: value }))
                  }
                />
                <span>
                  <span className="block text-sm font-medium text-gray-900 dark:text-white">
                    {label}
                  </span>
                  <span className="block text-xs text-gray-500 dark:text-gray-400">
                    {hint}
                  </span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="mb-6">
          <legend className="mb-2 text-sm text-gray-700 dark:text-gray-300">
            Mobile 4th tab
          </legend>
          <div role="radiogroup" aria-label="4th tab" className="space-y-2">
            {(
              [
                ["quest", "Quest", "Trophy tab. Needs GoGoQuest on."],
                [
                  "favorites",
                  "Favorites",
                  "Heart tab. Favorites stays in Profile too.",
                ],
                ["hidden", "Hide", "No 4th tab. Used when the bar is 5 tabs."],
              ] as const
            ).map(([value, label, hint]) => {
              const disabled = value === "quest" && questTabLocked;
              return (
                <label
                  key={value}
                  className={`flex items-start gap-3 rounded-xl border px-4 py-3 ${
                    disabled
                      ? "cursor-not-allowed opacity-50"
                      : "cursor-pointer"
                  } ${
                    draft.bottom_nav_4 === value
                      ? "border-brand-400 bg-brand-50/60 dark:border-brand-500/40 dark:bg-brand-500/10"
                      : "border-gray-200 dark:border-gray-800"
                  }`}
                >
                  <input
                    type="radio"
                    name="bottom_nav_4"
                    value={value}
                    checked={draft.bottom_nav_4 === value}
                    disabled={disabled}
                    className="mt-1"
                    onChange={() =>
                      setDraft((current) => ({
                        ...current,
                        bottom_nav_4: value,
                      }))
                    }
                  />
                  <span>
                    <span className="block text-sm font-medium text-gray-900 dark:text-white">
                      {label}
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      {hint}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="mb-4 max-w-md">
          <p className="mb-2 text-xs font-medium tracking-wide text-gray-500 uppercase">
            Phone
          </p>
          <PhonePreview draft={draft} />
        </div>
        <div className="mb-6 max-w-lg">
          <p className="mb-2 text-xs font-medium tracking-wide text-gray-500 uppercase">
            Desktop header
          </p>
          <DesktopPreview questOn={draft.quest === "live"} />
        </div>

        <label className="mb-2 flex items-start gap-3 text-sm text-gray-700 dark:text-gray-300">
          <input
            type="checkbox"
            checked={draft.quest === "live"}
            disabled
            className="mt-0.5"
          />
          <span>
            <span className="font-medium">GoGoQuest History</span>
            <span className="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">
              Follows GoGoQuest on — not the 4th tab.
            </span>
          </span>
        </label>
        <label className="mb-6 flex items-start gap-3 text-sm text-gray-700 dark:text-gray-300">
          <input type="checkbox" checked disabled className="mt-0.5" />
          <span>
            <span className="font-medium">Favorite Brands</span>
            <span className="mt-0.5 block text-xs text-gray-500 dark:text-gray-400">
              Always in Profile.
            </span>
          </span>
        </label>

        <MenuSaveBar
          dirty={dirty}
          saving={saving}
          selected={selected}
          view={view}
          onSave={() => {
            void save();
          }}
        />
      </section>
    </div>
  );
}
