"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";

import Button from "@/components/ui/button/Button";
import { CashbackAllowedChoice } from "@/components/offer/CashbackAllowedChoice";
import { usePermissions } from "@/hooks/usePermissions";
import { filterCountryOptions } from "@/lib/rbac/geoScope";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { apiClient, type AffiliateIntegrationCandidate } from "@/lib/api";
import { fetcher } from "@/lib/axios/client";
import type { ResCategoryList } from "@/types/category";
import {
  featureReportedOff,
  useFeatureStatus,
} from "@/lib/api/featureStatusApi";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";
import {
  CASHBACK_ALLOWED_ATTACH_REASON,
  CASHBACK_ALLOWED_CHANGE_ON_BRAND_PAGE,
  cashbackAllowedAnswer,
} from "@/lib/cashbackAllowed";
import { MEMBER_RATE_ATTACH_REASON } from "@/lib/memberRate";

const COUNTRIES = [
  "Thailand",
  "Indonesia",
  "Vietnam",
  "Philippines",
  "Laos",
  "Malaysia",
  "Singapore",
] as const;

const PARTNERS = [
  { value: "involve", label: "Involve Asia" },
  { value: "optimise", label: "Optimise" },
  { value: "accesstrade", label: "Accesstrade" },
  { value: "impact", label: "Impact" },
] as const;

type ManagedSource = (typeof PARTNERS)[number]["value"];
type IntegrationMode = "none" | "manual" | "managed";

function candidateLabel(candidate: AffiliateIntegrationCandidate) {
  const displayName =
    candidate.partner_display_name ||
    candidate.offer_name_display ||
    candidate.offer_name ||
    `Campaign ${candidate.provider_external_id || candidate.offer_id}`;
  const countryPart = candidate.countries?.trim()
    ? ` (${candidate.countries.trim()})`
    : "";
  return `${displayName}${countryPart} · #${candidate.offer_id}`;
}

export default function BrandFirstCreateForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { apiRole, can, canMutateGlobal, countrySet } = usePermissions();
  const mayMutateGlobal = canMutateGlobal ?? true;
  const scopedCountrySet = countrySet ?? "all";
  const countryOptions = filterCountryOptions(
    COUNTRIES.map((value) => ({ value })),
    scopedCountrySet,
  ).map((option) => option.value as (typeof COUNTRIES)[number]);
  const canManageBrands = can("brands:manage");
  const featureStatus = useFeatureStatus();
  // The API refuses every integration write until its one-time index
  // migration ran (#2886). Offer "Create Brand only" instead of a 503.
  const routingOff = featureReportedOff(
    featureStatus.data,
    "brand_affiliate_linking",
  );
  const canManageAffiliateRoutes =
    (apiRole === "superadmin" || apiRole === "super_admin") && !routingOff;
  const [submitting, setSubmitting] = useState(false);
  const [brandName, setBrandName] = useState("");
  // #4365: the API takes a brand's categories from the category list and
  // refuses any other, so the form offers the list's names to pick.
  const categoryList = useQuery<ResCategoryList[]>({
    queryKey: ["getCategory", "brand-first-create"],
    queryFn: () => fetcher("/offer/admin/category/list"),
    staleTime: 60_000,
  });
  const listedCategoryNames = [
    ...new Set(
      (Array.isArray(categoryList.data) ? categoryList.data : [])
        .map((row) => (typeof row?.name === "string" ? row.name.trim() : ""))
        .filter(Boolean),
    ),
  ];
  const [pickedCategories, setPickedCategories] = useState<string[] | null>(
    null,
  );
  // Until the admin picks, a new brand starts on Shopping when the list has it.
  const chosenCategories =
    pickedCategories ??
    listedCategoryNames.filter((entry) => entry.toLowerCase() === "shopping");
  const toggleCategory = (entry: string) =>
    setPickedCategories(
      chosenCategories.includes(entry)
        ? chosenCategories.filter((picked) => picked !== entry)
        : [...chosenCategories, entry],
    );
  const [country, setCountry] = useState<(typeof COUNTRIES)[number]>(
    () => countryOptions[0] ?? "Thailand",
  );
  const selectedCountry = countryOptions.includes(country)
    ? country
    : (countryOptions[0] ?? "Thailand");
  const [isGlobal, setIsGlobal] = useState(false);
  const [shopSlug, setShopSlug] = useState("");
  const [shopVisible, setShopVisible] = useState(false);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoCircleFile, setLogoCircleFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);
  const [integrationMode, setIntegrationMode] = useState<IntegrationMode>(() =>
    canManageAffiliateRoutes ? "managed" : "none",
  );
  // A Super Admin starts on "Attach discovered campaign". When the API then
  // reports linking off, fall back to "Create Brand only" so the form stays
  // submittable instead of keeping a disabled option selected.
  if (routingOff && integrationMode !== "none") {
    setIntegrationMode("none");
  }
  const [partner, setPartner] = useState<ManagedSource>("involve");
  const [trackingLink, setTrackingLink] = useState("");
  const [candidateSearch, setCandidateSearch] = useState("");
  const [candidateId, setCandidateId] = useState("");
  const [priority, setPriority] = useState("100");
  // Paste mode saves a hidden Impact offer for Impact, and an unshoppable
  // `source: 'manual'` row for every other partner (#2156, #3562).
  const pastesManualLink = integrationMode === "manual" && partner !== "impact";
  const [createdBrandId, setCreatedBrandId] = useState<string | null>(null);
  // #3112: the admin's "Partner allows cashback" pick, kept per campaign so a
  // pick never carries over to another campaign.
  const [cashbackPick, setCashbackPick] = useState<{
    id: string;
    value: boolean;
  } | null>(null);

  const candidates = useQuery({
    queryKey: ["brand", "integration-candidates", partner],
    queryFn: () => apiClient.getAffiliateIntegrationCandidates(partner),
    enabled: integrationMode === "managed" && canManageAffiliateRoutes,
    staleTime: 30_000,
  });

  // #3112: attaching puts the campaign live, so the API needs "Partner allows
  // cashback" answered. A stored answer is shown read only (the attach can
  // save one only while none is stored); otherwise the admin answers here.
  const selectedCandidate = candidateId
    ? (candidates.data ?? []).find((row) => row._id === candidateId)
    : undefined;
  const storedCashbackAllowed = cashbackAllowedAnswer(
    selectedCandidate?.cashback_allowed,
  );
  const cashbackAllowed =
    storedCashbackAllowed ??
    (cashbackPick && cashbackPick.id === candidateId
      ? cashbackPick.value
      : null);
  // #3112 S4: attaching puts the campaign live, which the API refuses
  // (409 MEMBER_RATE_MISSING) without a member rate. Only an explicit `false`
  // from the API blocks here; an older API that does not say leaves the
  // check to the attach itself.
  const candidateMissesMemberRate =
    selectedCandidate?.has_member_rate === false;

  const filteredCandidates = (candidates.data ?? []).filter((candidate) => {
    const query = candidateSearch.trim().toLowerCase();
    if (!query) return true;
    return (
      candidateLabel(candidate).toLowerCase().includes(query) ||
      String(candidate.offer_id).includes(query) ||
      String(candidate.merchant_id).includes(query)
    );
  });

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = brandName.trim();
    if (!name) {
      toast.error("Enter the canonical Brand name.");
      return;
    }
    if (!logoFile) {
      toast.error("Upload the canonical square logo. It will be stored in R2.");
      return;
    }
    // #4365: with the list unread the form would send no category, so a new
    // brand would silently lose the Shopping default.
    if (categoryList.isPending) {
      toast.error("Wait for the category list to load, then create the brand.");
      return;
    }
    if (categoryList.isError) {
      toast.error(
        "The category list cannot be read, so the brand would have no category. Press Retry, then create the brand.",
      );
      return;
    }
    if (integrationMode !== "none" && !canManageAffiliateRoutes) {
      toast.error(
        routingOff
          ? "Linking a brand is not available yet. Choose Create Brand only."
          : "Affiliate integrations and country routes require a Super Admin.",
      );
      return;
    }
    if (integrationMode === "manual" && !trackingLink.trim()) {
      toast.error("A manual integration needs an affiliate tracking URL.");
      return;
    }
    if (integrationMode === "managed" && !candidateId) {
      toast.error("Select one discovered partner campaign.");
      return;
    }
    // Refuse before the Brand is created, so a missing answer never leaves a
    // Brand without its campaign.
    if (integrationMode === "managed" && cashbackAllowed === null) {
      toast.error(CASHBACK_ALLOWED_ATTACH_REASON);
      return;
    }
    if (integrationMode === "managed" && candidateMissesMemberRate) {
      toast.error(MEMBER_RATE_ATTACH_REASON);
      return;
    }
    const parsedPriority = Number(priority);
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0) {
      toast.error("Route priority must be a whole number of 0 or greater.");
      return;
    }

    const formData = new FormData();
    formData.append("brand_name", name);
    formData.append("default_country", selectedCountry);
    formData.append("is_global", String(mayMutateGlobal && isGlobal));
    formData.append(
      "categories",
      JSON.stringify(
        listedCategoryNames.filter((entry) => chosenCategories.includes(entry)),
      ),
    );
    if (shopSlug.trim()) formData.append("shop_slug", shopSlug.trim());
    formData.append("shop_visible", String(shopVisible));
    formData.append("logo", logoFile);
    if (logoCircleFile) formData.append("logo_circle", logoCircleFile);
    if (bannerFile) formData.append("banner", bannerFile);

    setSubmitting(true);
    try {
      let targetBrandId = createdBrandId;
      if (!targetBrandId) {
        const brand = await apiClient.createCanonicalBrand(formData);
        targetBrandId = brand._id;
        setCreatedBrandId(brand._id);
      }
      let attachedOfferId: string | undefined;
      if (integrationMode !== "none") {
        try {
          const pasteSource =
            partner === "impact" ? ("impact" as const) : ("manual" as const);
          const attached = await apiClient.attachAffiliateIntegration(
            targetBrandId,
            {
              source: integrationMode === "manual" ? pasteSource : partner,
              sync_mode: integrationMode,
              ...(integrationMode === "manual"
                ? {
                    tracking_link: trackingLink.trim(),
                    affiliate_network_id:
                      partner === "involve" ? "involve_asia" : partner,
                  }
                : {
                    integration_id: candidateId,
                    ...(storedCashbackAllowed === null &&
                    cashbackAllowed !== null
                      ? { cashback_allowed: cashbackAllowed }
                      : {}),
                  }),
              countries: [selectedCountry],
              priority: parsedPriority,
              route_enabled: true,
            },
          );
          if (
            attached &&
            typeof (attached as { _id?: unknown })._id === "string"
          ) {
            attachedOfferId = (attached as { _id: string })._id;
          }
        } catch (error) {
          toast.error(
            `Brand created, but its affiliate integration was not attached: ${getApiErrorMessage(error, "check the campaign selection and submit again to retry attaching.")}`,
          );
          return;
        }
      }
      void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
      void queryClient.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
      // A pasted URL for any partner but Impact saves a `source: 'manual'` row,
      // which the API 404s and never mints (#2156). Its toast must not suggest
      // that setting it Live makes it shoppable (#2885).
      toast.success(
        integrationMode === "none"
          ? `Brand "${name}" created. Attach a tracking link from Brand detail when ready.`
          : pastesManualLink
            ? `Brand "${name}" saved with a pasted tracking URL. Customers cannot shop it until a partner campaign is attached.`
            : `Brand "${name}" created. New offers stay hidden until you set them Live.`,
      );
      router.push(
        attachedOfferId
          ? `/brands/${attachedOfferId}`
          : `/brands/parent/${targetBrandId}`,
      );
    } catch (error) {
      toast.error(getApiErrorMessage(error, "Could not create Brand."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="max-w-4xl space-y-6 rounded-2xl border border-gray-200 bg-white p-6 sm:p-8 dark:border-gray-800 dark:bg-white/[0.03]"
    >
      <div>
        <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
          Create Brand
        </h1>
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
          Brand identity, R2 media, shop settings, and approved products belong
          to GoGoCash. Affiliate integrations only supply commercial links and
          terms.
        </p>
      </div>

      {!canManageBrands ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200">
          You do not have permission to manage Brands.
        </p>
      ) : null}

      <fieldset disabled={!canManageBrands || submitting} className="space-y-6">
        <section className="space-y-4 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <div>
            <h2 className="font-medium text-gray-900 dark:text-white">
              1. Canonical Brand identity
            </h2>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              This is the single source of truth across cashback, shop, and
              product surfaces.
            </p>
          </div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
            Brand name
            <input
              value={brandName}
              onChange={(event) => setBrandName(event.target.value)}
              required
              className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              placeholder="e.g. Shopee"
            />
          </label>
          <fieldset>
            <legend className="text-head-sm font-medium text-gray-800 dark:text-gray-300">
              Categories
            </legend>
            {categoryList.isPending ? (
              <p
                role="status"
                className="text-head-md-desc mt-1.5 text-gray-600 dark:text-gray-400"
              >
                Loading categories…
              </p>
            ) : categoryList.isError ? (
              <div
                role="alert"
                className="mt-1.5 flex flex-wrap items-center gap-3"
              >
                <p className="text-head-md-desc text-red-600 dark:text-red-300">
                  The category list cannot be read right now.
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={categoryList.isFetching}
                  onClick={() => void categoryList.refetch()}
                >
                  {categoryList.isFetching ? "Retrying…" : "Retry"}
                </Button>
              </div>
            ) : listedCategoryNames.length === 0 ? (
              <p className="text-head-md-desc mt-1.5 text-gray-600 dark:text-gray-400">
                No categories yet. Add one in Category first.
              </p>
            ) : (
              <div className="mt-1.5 flex flex-wrap gap-x-5 gap-y-2">
                {listedCategoryNames.map((name) => (
                  <label
                    key={name}
                    className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-gray-300"
                  >
                    <input
                      type="checkbox"
                      checked={chosenCategories.includes(name)}
                      onChange={() => toggleCategory(name)}
                    />
                    {name}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Default country
              <select
                value={selectedCountry}
                onChange={(event) =>
                  setCountry(event.target.value as (typeof COUNTRIES)[number])
                }
                className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              >
                {countryOptions.map((option) => (
                  <option key={option}>{option}</option>
                ))}
              </select>
            </label>
            {mayMutateGlobal ? (
              <label className="flex items-center gap-3 pt-7 text-sm text-gray-700 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={isGlobal}
                  onChange={(event) => setIsGlobal(event.target.checked)}
                />
                Available worldwide (falls back to default country)
              </label>
            ) : null}
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <div>
            <h2 className="font-medium text-gray-900 dark:text-white">
              2. GoGoCash-owned R2 media
            </h2>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Partner logos are never imported. These files are stored under
              media.gogocash.co with ownership proof.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Square logo <span className="text-red-500">*</span>
              <input
                type="file"
                accept="image/*"
                required
                onChange={(event) =>
                  setLogoFile(event.target.files?.[0] ?? null)
                }
                className="mt-1.5 block w-full text-xs text-gray-600 dark:text-gray-300"
              />
            </label>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Circle logo (optional)
              <input
                type="file"
                accept="image/*"
                onChange={(event) =>
                  setLogoCircleFile(event.target.files?.[0] ?? null)
                }
                className="mt-1.5 block w-full text-xs text-gray-600 dark:text-gray-300"
              />
            </label>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Banner (optional)
              <input
                type="file"
                accept="image/*"
                onChange={(event) =>
                  setBannerFile(event.target.files?.[0] ?? null)
                }
                className="mt-1.5 block w-full text-xs text-gray-600 dark:text-gray-300"
              />
            </label>
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <div>
            <h2 className="font-medium text-gray-900 dark:text-white">
              3. Shop profile (optional)
            </h2>
          </div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
            Shop slug
            <input
              value={shopSlug}
              onChange={(event) => setShopSlug(event.target.value)}
              className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              placeholder="shopee-th"
            />
          </label>
          <label className="flex items-center gap-3 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={shopVisible}
              onChange={(event) => setShopVisible(event.target.checked)}
            />
            Make shop profile visible when published
          </label>
        </section>

        <section className="space-y-4 rounded-xl border border-gray-200 p-4 dark:border-gray-700">
          <div>
            <h2 className="font-medium text-gray-900 dark:text-white">
              4. Optional affiliate integration
            </h2>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              The selected country route opens this integration. You can add
              more partners and change their priority from the Brand detail page
              after creation.
            </p>
          </div>
          <div className="flex flex-wrap gap-4 text-sm text-gray-700 dark:text-gray-300">
            {(
              [
                ["manual", "Paste tracking URL"],
                ["managed", "Attach discovered campaign"],
                ["none", "Create Brand only"],
              ] as const
            ).map(([mode, label]) => (
              <label key={mode} className="flex items-center gap-2">
                <input
                  type="radio"
                  checked={integrationMode === mode}
                  onChange={() => setIntegrationMode(mode)}
                  disabled={mode !== "none" && !canManageAffiliateRoutes}
                />
                {label}
              </label>
            ))}
          </div>

          {!canManageAffiliateRoutes ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200">
              {routingOff
                ? `Linking a brand is not available yet. ${routingOff.whenOff}`
                : "A Super Admin attaches affiliate integrations and controls country route priority. You can create the canonical Brand now and hand off the integration step safely."}
            </p>
          ) : null}

          {integrationMode !== "none" && !routingOff ? (
            <>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                Partner
                <select
                  value={partner}
                  onChange={(event) => {
                    setPartner(event.target.value as ManagedSource);
                    setCandidateId("");
                  }}
                  className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                >
                  {PARTNERS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>

              {integrationMode === "manual" ? (
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Affiliate tracking URL
                  <input
                    type="url"
                    value={trackingLink}
                    onChange={(event) => setTrackingLink(event.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                    placeholder="https://…"
                  />
                  <span className="mt-1 block text-xs font-normal text-gray-500 dark:text-gray-400">
                    {partner === "impact"
                      ? "Impact click URLs (/c/6999675/…/campaignId) create a hidden Impact offer. Mint stays gated until an Active contract."
                      : "This stays manual until a verified provider campaign is attached. No provider IDs are inferred from this URL."}
                  </span>
                </label>
              ) : (
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                  Discovered campaign
                  <input
                    type="search"
                    value={candidateSearch}
                    onChange={(event) => setCandidateSearch(event.target.value)}
                    disabled={candidates.isLoading || Boolean(candidates.error)}
                    placeholder="Filter campaigns by name, country, or offer ID (e.g. Apple)…"
                    className="text-head-sm mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900 disabled:opacity-60 dark:border-gray-800 dark:bg-gray-900 dark:text-white"
                  />
                  <select
                    value={candidateId}
                    onChange={(event) => {
                      const nextId = event.target.value;
                      setCandidateId(nextId);
                      const picked = (candidates.data ?? []).find(
                        (item) => item._id === nextId,
                      );
                      if (picked?.countries) {
                        const matchedCountry = countryOptions.find(
                          (option) =>
                            option.toLowerCase() ===
                            picked.countries?.trim().toLowerCase(),
                        );
                        if (matchedCountry) {
                          setCountry(matchedCountry);
                        }
                      }
                    }}
                    disabled={candidates.isLoading || Boolean(candidates.error)}
                    className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                  >
                    <option value="">
                      {candidates.isLoading
                        ? "Loading campaigns…"
                        : `Select a discovered campaign (${filteredCandidates.length} matching)…`}
                    </option>
                    {filteredCandidates.map((candidate) => (
                      <option
                        key={candidate._id}
                        value={candidate._id}
                        disabled={
                          candidate.partner_availability === "unavailable"
                        }
                      >
                        {candidateLabel(candidate)} · {candidate.source} ·{" "}
                        {candidate.partner_availability ?? "unknown"}
                      </option>
                    ))}
                  </select>
                  {candidates.error ? (
                    <span className="mt-1 block text-xs font-normal text-red-600">
                      Could not load campaigns. Check the partner sync and try
                      again.
                    </span>
                  ) : null}
                </label>
              )}

              {pastesManualLink ? (
                <p
                  role="note"
                  className="text-head-sm rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-600"
                >
                  <strong className="font-semibold">
                    Customers cannot shop or earn cashback here.
                  </strong>{" "}
                  A pasted link has no partner tracking, so the app keeps this
                  shop page unavailable. To launch an Involve-approved brand,
                  choose Attach discovered campaign, or use New Brand → Import
                  one brand from Involve on the{" "}
                  <Link href="/brands" className="underline underline-offset-2">
                    Brands list
                  </Link>
                  .
                </p>
              ) : null}

              {integrationMode === "managed" && candidateId ? (
                <div>
                  <CashbackAllowedChoice
                    name="create-brand-cashback-allowed"
                    value={cashbackAllowed}
                    onChange={
                      storedCashbackAllowed === null
                        ? (value) => setCashbackPick({ id: candidateId, value })
                        : undefined
                    }
                  />
                  {storedCashbackAllowed !== null ? (
                    <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                      {CASHBACK_ALLOWED_CHANGE_ON_BRAND_PAGE}
                    </p>
                  ) : cashbackAllowed === null ? (
                    <p className="text-head-sm-desc mt-1 text-amber-700 dark:text-amber-600">
                      {CASHBACK_ALLOWED_ATTACH_REASON}
                    </p>
                  ) : null}
                  {candidateMissesMemberRate ? (
                    <p className="text-head-sm-desc mt-1 text-amber-700 dark:text-amber-600">
                      {MEMBER_RATE_ATTACH_REASON}
                    </p>
                  ) : null}
                </div>
              ) : null}

              <label className="block max-w-xs text-sm font-medium text-gray-700 dark:text-gray-300">
                Country route priority
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={priority}
                  onChange={(event) => setPriority(event.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                />
                <span className="mt-1 block text-xs font-normal text-gray-500 dark:text-gray-400">
                  Lower numbers win. Add fallback routes later from the Brand
                  detail page.
                </span>
              </label>
            </>
          ) : null}
        </section>

        <p className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/20 dark:text-blue-200">
          Top Brands are curated after creation from stable Brand identities.
          Product feeds remain review candidates until you approve a
          GoGoCash-owned catalog product.
        </p>

        <div className="flex justify-end">
          <Button type="submit" disabled={!canManageBrands || submitting}>
            {submitting ? "Creating…" : "Create Brand"}
          </Button>
        </div>
      </fieldset>
    </form>
  );
}
