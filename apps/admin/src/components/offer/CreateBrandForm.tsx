"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api";
import { normalizeBrandCategoryTags } from "@/lib/brandCategoryTags";
import { AFFILIATE_NETWORKS } from "@/data/affiliateNetworks";
import { mergeDeeplinkStoreOptions } from "@/data/deeplinkStores";
import toast from "react-hot-toast";
import { usePermissions } from "@/hooks/usePermissions";
import { filterCountryOptions } from "@/lib/rbac/geoScope";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import { applyPlatformFee } from "@/lib/commissionFee";
import {
  MAX_CAP_OFF_COPY,
  MAX_CAP_REQUIRED_MESSAGE,
  MAX_CAP_USE_DOT_MESSAGE,
  maxCapCurrency,
  maxCapHasComma,
  parseMaxCapAmount,
  takeMaxCapTyped,
} from "@/lib/offerMaxCap";
import {
  finalizeProductTypeRows,
  netCommissionFromRaw,
} from "@/lib/productTypeCommission";
import { reorder } from "@/lib/reorder";
import { defaultLookupFromBrandAndCountry } from "@/lib/createBrandLookupSlug";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import NoData from "@/components/common/NoData";
import { FormSectionJumpNav } from "@/components/form/FormSectionJumpNav";
import Button from "@/components/ui/button/Button";
import Switch from "@/components/form/switch/Switch";
import Input from "@/components/form/input/InputField";
import TextArea from "@/components/form/input/TextArea";
import { fetcher } from "@/lib/axios/client";
import type { ResCategoryList } from "@/types/category";
import { OfferPolicyModeSwitch } from "./OfferPolicyModeSwitch";
import { TrackingPeriodManualEditor } from "./TrackingPeriodManualEditor";
import ProductTypeTable from "./ProductTypeTable";
import {
  CUSTOM_POLICY_CATEGORY_ID,
  type OfferPolicyMode,
} from "@/lib/offerPolicyMode";
import {
  memberShownTermsMapFromCategoryList,
  policyTermsMapFromCategoryList,
  resolveConfiguredOfferPolicyTerms,
  resolveOfferGoGoCashCategoryName,
  templateTermsToStore,
} from "@/lib/offerPolicyTerms";
import {
  DEFAULT_OFFER_DISPLAY_TAGS,
  type OfferDisplayTags,
  type OfferProductTypeEntry,
} from "@/types/api";
import {
  DEFAULT_FLOW_TYPE,
  formatTrackingDays,
  MAX_TRACKING_PERIOD_DAYS,
  MIN_TRACKING_PERIOD_DAYS,
  resolveManualTrackingPeriodDays,
  resolveTrackingPeriodPreview,
} from "@/lib/offerTrackingPeriod";

function FieldLabel({
  label,
  description,
}: {
  label: string;
  description: string;
}) {
  return (
    <div className="mb-1.5">
      <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
        {label}
      </p>
      <p className="text-xs text-gray-500 dark:text-gray-400">{description}</p>
    </div>
  );
}

function buildCreateBrandTagPreviewChips(
  tags: OfferDisplayTags,
  feedCategoryLabel: string,
): string[] {
  const chips: string[] = [];
  if (tags.brand_category_enabled) {
    chips.push(
      tags.brand_category_label.trim() ||
        (feedCategoryLabel.trim() ? feedCategoryLabel : "Brand category"),
    );
  }
  if (tags.extra_cashback_tag) chips.push("Extra cashback");
  if (tags.grab_coupon_tag) chips.push("Grab Coupon");
  if (tags.expire_in_days_enabled && tags.expire_in_days != null) {
    chips.push(`Expire in ${tags.expire_in_days} days`);
  }
  return chips;
}

/** Default offer category label until a partner feed assigns another (matches mock create). */
const CREATE_BRAND_INITIAL_CATEGORY = "Shopping";

/**
 * Product-type row plus per-row commission-entry UI state. `entry_mode` and
 * `commission_raw` are editing-only and stripped from the submit payload;
 * user-facing fields such as `description` survive finalization.
 */
type CreateBrandProductTypeRow = OfferProductTypeEntry & {
  entry_mode?: "manual" | "auto";
};

const EMPTY_CREATE_BRAND_PT_DRAFT: CreateBrandProductTypeRow = {
  name: "",
  commission_info: "",
  deeplink: "",
  description: "",
  entry_mode: "manual",
  commission_raw: "",
  pay_in: "cashback",
};

const SCROLL_CLASS = "scroll-mt-[4.5rem]";

const CREATE_BRAND_JUMP_LINKS = [
  { id: "create-brand-section-setup", label: "Setup" },
  { id: "create-brand-section-brand", label: "Brand" },
  { id: "create-brand-section-product", label: "Product types" },
  { id: "create-brand-section-offer-copy", label: "Offer copy" },
  { id: "create-brand-section-merch", label: "Tags & feed" },
  { id: "create-brand-section-policy", label: "Policy" },
  {
    id: "create-brand-section-tracking-period",
    label: "Cashback tracking period",
  },
  { id: "create-brand-section-media", label: "Media" },
  { id: "create-brand-section-internal", label: "Internal" },
] as const;

/**
 * Editable-field defaults for a brand-new create form. Used as the baseline for
 * the "disable Save until something changed" guard: Save stays disabled while the
 * current field values still deep-equal this snapshot. `addAnotherCountry` is a
 * save-mode toggle (not brand content), so it is intentionally excluded.
 */
const CREATE_BRAND_INITIAL_SNAPSHOT = {
  brandName: "",
  affiliateNetworkId: "involve_asia",
  deeplinkStoreId: "global",
  trackingLink: "",
  // #519 — a country-specific brand can target multiple countries. Stored as a
  // list; the API + admin table already treat `countries` as a comma-separated string.
  countries: ["Thailand"] as string[],
  currency: "THB",
  lookupValue: "",
  syncLookupFromBrandCountry: true,
  description: "",
  isGlobal: false,
  isPlatform: false,
  commissionEntryMode: "manual" as "manual" | "auto",
  commissionPercentInput: "",
  commissionRawInput: "",
  allProductTypes: true,
  productTypes: [] as CreateBrandProductTypeRow[],
  maxCapOn: false,
  maxCapInput: "",
  noteToUser: "",
  offerDisplayTags: { ...DEFAULT_OFFER_DISPLAY_TAGS } as OfferDisplayTags,
  policyMode: "template" as OfferPolicyMode,
  policyCategoryId: "",
  templateTerms: "",
  customTerms: "",
  trackingPeriodMode: "auto" as "auto" | "manual",
  trackingDays: null as number | null,
  confirmDays: null as number | null,
  flowType: DEFAULT_FLOW_TYPE as "three_step" | "two_step",
  trackingSubtitle: null as string | null,
  confirmSubtitle: null as string | null,
  hasLogo: false,
  hasBanner: false,
};

const COUNTRY_OPTIONS = [
  { label: "Thailand", value: "Thailand" },
  { label: "Indonesia", value: "Indonesia" },
  { label: "Vietnam", value: "Vietnam" },
  { label: "Philippines", value: "Philippines" },
  { label: "Malaysia", value: "Malaysia" },
  { label: "Singapore", value: "Singapore" },
  { label: "United States of America", value: "United States of America" },
  { label: "United Kingdom", value: "United Kingdom" },
] as const;

export default function CreateBrandForm() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can, canMutateGlobal, countrySet } = usePermissions();
  const canManageBrands = can("brands:manage");
  const mayMutateGlobal = canMutateGlobal ?? true;
  const scopedCountrySet = countrySet ?? "all";
  const countryOptions = filterCountryOptions(
    COUNTRY_OPTIONS,
    scopedCountrySet,
  );
  // Platform fee % from Fee Structure (falls back to 30 while loading / on error).
  const { feePercent, isFallback: feeIsFallback } = useSystemFeePercent();
  const [brandName, setBrandName] = useState("");
  const [affiliateNetworkId, setAffiliateNetworkId] = useState("involve_asia");
  const [deeplinkStoreId, setDeeplinkStoreId] = useState("global");
  const [trackingLink, setTrackingLink] = useState("");
  // #519 — country-specific availability supports multiple countries (chips below).
  const [countries, setCountries] = useState<string[]>(() =>
    countryOptions[0] ? [countryOptions[0].value] : ["Thailand"],
  );
  const [currency, setCurrency] = useState("THB");
  const [lookupValue, setLookupValue] = useState("");
  const [syncLookupFromBrandCountry, setSyncLookupFromBrandCountry] =
    useState(true);
  const [description, setDescription] = useState("");
  // Brand visibility: when isGlobal=true the brand is shown to customers in every country;
  // otherwise only customers whose country matches `countries` see it. Global brands fall
  // back to the fixed Thailand variant for users whose country has no dedicated line.
  const [isGlobal, setIsGlobal] = useState(false);
  // Platform/marketplace brand (Shopee/Lazada/TikTok Shop) vs single brand.
  // Drives brand-detail related suggestions (own shops/products vs similar brands). See #503.
  const [isPlatform, setIsPlatform] = useState(false);
  const [commissionEntryMode, setCommissionEntryMode] = useState<
    "manual" | "auto"
  >("manual");
  const [commissionPercentInput, setCommissionPercentInput] = useState("");
  // Auto mode: raw partner % the admin types; the saved net is derived from it.
  const [commissionRawInput, setCommissionRawInput] = useState("");
  const [allProductTypes, setAllProductTypes] = useState(true);
  const [productTypes, setProductTypes] = useState<CreateBrandProductTypeRow[]>(
    [],
  );
  // Draft frame above ProductTypeTable (FormOffer pattern): commit on Add/Update.
  const [productTypeDraft, setProductTypeDraft] =
    useState<CreateBrandProductTypeRow>(EMPTY_CREATE_BRAND_PT_DRAFT);
  const [editingProductIndex, setEditingProductIndex] = useState<number | null>(
    null,
  );
  // #2849: Max cap is a switch. Off (the default) sends no cap, so the
  // platform-wide safety cap applies; On needs an amount above 0.
  const [maxCapOn, setMaxCapOn] = useState(false);
  const [maxCapInput, setMaxCapInput] = useState("");
  const capCurrency = maxCapCurrency(currency);
  const [noteToUser, setNoteToUser] = useState("");
  const [offerDisplayTags, setOfferDisplayTags] = useState<OfferDisplayTags>({
    ...DEFAULT_OFFER_DISPLAY_TAGS,
  });
  const [policyMode, setPolicyMode] = useState<OfferPolicyMode>("template");
  const [policyCategoryId, setPolicyCategoryId] = useState("");
  const [templateTerms, setTemplateTerms] = useState("");
  const [templateTermsTouched, setTemplateTermsTouched] = useState(false);
  const [customTerms, setCustomTerms] = useState("");
  const [trackingPeriodMode, setTrackingPeriodMode] = useState<
    "auto" | "manual"
  >("auto");
  const [trackingDays, setTrackingDays] = useState<number | null>(null);
  const [confirmDays, setConfirmDays] = useState<number | null>(null);
  const [flowType, setFlowType] = useState<"three_step" | "two_step">(
    DEFAULT_FLOW_TYPE,
  );
  const [trackingSubtitle, setTrackingSubtitle] = useState<string | null>(null);
  const [confirmSubtitle, setConfirmSubtitle] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // When true, after a successful save the form keeps the brand-level fields (name, logos,
  // description, availability) but clears the country / tracking inputs so the admin can
  // add another country variant of the same brand without re-entering shared info.
  const [addAnotherCountry, setAddAnotherCountry] = useState(false);

  const resetCountryVariantFields = () => {
    // Country-specific fields — wiped after save when "Add another country" is on.
    // Global brands fall back to the fixed Thailand default, so start there too.
    setCountries(["Thailand"]);
    setCurrency("THB");
    setTrackingLink("");
    setLookupValue("");
    setSyncLookupFromBrandCountry(true);
    setCommissionEntryMode("manual");
    setCommissionPercentInput("");
    setCommissionRawInput("");
    setMaxCapOn(false);
    setMaxCapInput("");
    setNoteToUser("");
    setProductTypes([]);
    setProductTypeDraft(EMPTY_CREATE_BRAND_PT_DRAFT);
    setEditingProductIndex(null);
    setAllProductTypes(true);
    setDeeplinkStoreId("global");
    setPolicyMode("template");
    setPolicyCategoryId("");
    setTemplateTerms("");
    setTemplateTermsTouched(false);
    setCustomTerms("");
    setOfferDisplayTags({ ...DEFAULT_OFFER_DISPLAY_TAGS });
    // Cashback tracking period is per-country too (a partner's windows differ by
    // market), so it resets with the rest — otherwise the next variant silently
    // inherits the previous country's manual day counts.
    setTrackingPeriodMode("auto");
    setTrackingDays(null);
    setConfirmDays(null);
    setFlowType(DEFAULT_FLOW_TYPE);
    setTrackingSubtitle(null);
    setConfirmSubtitle(null);
    // Brand-level fields kept: brandName, logos, banners, description, isGlobal.
  };
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [bannerFile, setBannerFile] = useState<File | null>(null);

  // Drives "disable Save until something changed": dirty the moment any editable
  // field departs from the empty-create baseline, clean again if reverted.
  const formDirty = useMemo(
    () =>
      isDirty(
        {
          brandName,
          affiliateNetworkId,
          deeplinkStoreId,
          trackingLink,
          countries,
          currency,
          lookupValue,
          syncLookupFromBrandCountry,
          description,
          isGlobal,
          isPlatform,
          commissionEntryMode,
          commissionPercentInput,
          commissionRawInput,
          allProductTypes,
          productTypes,
          maxCapOn,
          maxCapInput,
          noteToUser,
          offerDisplayTags,
          policyMode,
          policyCategoryId,
          templateTerms,
          customTerms,
          trackingPeriodMode,
          trackingDays,
          confirmDays,
          flowType,
          trackingSubtitle,
          confirmSubtitle,
          hasLogo: logoFile != null,
          hasBanner: bannerFile != null,
        },
        CREATE_BRAND_INITIAL_SNAPSHOT,
      ),
    [
      brandName,
      affiliateNetworkId,
      deeplinkStoreId,
      trackingLink,
      countries,
      currency,
      lookupValue,
      syncLookupFromBrandCountry,
      description,
      isGlobal,
      isPlatform,
      commissionEntryMode,
      commissionPercentInput,
      commissionRawInput,
      allProductTypes,
      productTypes,
      maxCapOn,
      maxCapInput,
      noteToUser,
      offerDisplayTags,
      policyMode,
      policyCategoryId,
      templateTerms,
      customTerms,
      trackingPeriodMode,
      trackingDays,
      confirmDays,
      flowType,
      trackingSubtitle,
      confirmSubtitle,
      logoFile,
      bannerFile,
    ],
  );

  // Live "% after fee" preview for the auto two-box; also the net submitted
  // as commission_store when the form saves in auto mode.
  const autoCommissionNet = useMemo(() => {
    const raw = commissionRawInput.trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? applyPlatformFee(n, feePercent) : null;
  }, [commissionRawInput, feePercent]);

  const cancelProductTypeDraft = () => {
    setProductTypeDraft(EMPTY_CREATE_BRAND_PT_DRAFT);
    setEditingProductIndex(null);
  };

  const commitProductTypeDraft = () => {
    if (!productTypeDraft.name.trim()) {
      toast.error("Product type name is required.");
      return;
    }
    const mode = productTypeDraft.entry_mode ?? "manual";
    const raw = (productTypeDraft.commission_raw ?? "").trim();
    const net = mode === "auto" ? netCommissionFromRaw(raw, feePercent) : "";
    const committed: CreateBrandProductTypeRow = {
      name: productTypeDraft.name.trim(),
      description: (productTypeDraft.description ?? "").trim(),
      deeplink: (productTypeDraft.deeplink ?? "").trim(),
      pay_in: "cashback",
      entry_mode: mode,
      commission_raw: mode === "auto" ? raw : "",
      commission_info:
        mode === "auto"
          ? net === ""
            ? ""
            : `${net}%`
          : (productTypeDraft.commission_info ?? "").trim(),
    };
    const editing = editingProductIndex;
    setProductTypes((prev) =>
      editing !== null && editing < prev.length
        ? prev.map((row, i) => (i === editing ? committed : row))
        : [...prev, committed],
    );
    setProductTypeDraft(EMPTY_CREATE_BRAND_PT_DRAFT);
    setEditingProductIndex(null);
    toast.success(
      editing !== null ? "Product type updated" : "Product type added",
    );
  };

  const editProductTypeRow = (index: number) => {
    const entry = productTypes[index];
    if (!entry) return;
    setProductTypeDraft({
      ...EMPTY_CREATE_BRAND_PT_DRAFT,
      ...entry,
      entry_mode: entry.entry_mode ?? "manual",
      commission_raw: entry.commission_raw ?? "",
      description: entry.description ?? "",
    });
    setEditingProductIndex(index);
  };

  const deleteProductTypeRow = (index: number) => {
    setProductTypes((prev) => prev.filter((_, i) => i !== index));
    if (editingProductIndex === index) {
      cancelProductTypeDraft();
    } else if (editingProductIndex !== null && editingProductIndex > index) {
      setEditingProductIndex(editingProductIndex - 1);
    }
  };

  const reorderProductTypeRow = (from: number, to: number) => {
    setProductTypes((prev) => reorder(prev, from, to));
    if (editingProductIndex === from) {
      setEditingProductIndex(to);
    } else if (editingProductIndex !== null) {
      // Keep the editing highlight on the same logical row after reorder.
      if (from < editingProductIndex && to >= editingProductIndex) {
        setEditingProductIndex(editingProductIndex - 1);
      } else if (from > editingProductIndex && to <= editingProductIndex) {
        setEditingProductIndex(editingProductIndex + 1);
      }
    }
  };

  const { data: policyCategories = [], isPending: policyCategoriesPending } =
    useQuery<ResCategoryList[]>({
      queryKey: ["getCategory", "create-brand-policy"],
      queryFn: () => fetcher("/offer/admin/category/list"),
      staleTime: 60_000,
    });

  const { data: policiesList = {} } = useQuery<
    unknown,
    Error,
    Record<string, string>
  >({
    queryKey: ["policyList", "create-brand"],
    queryFn: () => fetcher("/policy/category-list"),
    select: policyTermsMapFromCategoryList,
    staleTime: 30_000,
  });
  // #4968 H1: the same cached list, read as what the member app shows for
  // each category (English first, never the extra terms).
  const { data: memberShownPoliciesList = {} } = useQuery<
    unknown,
    Error,
    Record<string, string>
  >({
    queryKey: ["policyList", "create-brand"],
    queryFn: () => fetcher("/policy/category-list"),
    select: memberShownTermsMapFromCategoryList,
    staleTime: 30_000,
  });

  const categoriesSortedForTags = useMemo(
    () => [...policyCategories].sort((a, b) => a.name.localeCompare(b.name)),
    [policyCategories],
  );

  const categoriesForTagSelect = useMemo(() => {
    const seen = new Set<string>();
    const out: ResCategoryList[] = [];
    for (const c of categoriesSortedForTags) {
      const n = c.name.trim();
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push(c);
    }
    return out;
  }, [categoriesSortedForTags]);

  const policyCategoriesSorted = useMemo(
    () => [...policyCategories].sort((a, b) => a.name.localeCompare(b.name)),
    [policyCategories],
  );

  // #4968 F5: with no pick, a new brand follows the category the API reads
  // for it: the brand-category label when the tag is on (the create sends no
  // label otherwise), else the partner feed category the create stores.
  const createOwnCategoryName = resolveOfferGoGoCashCategoryName(
    offerDisplayTags.brand_category_enabled
      ? offerDisplayTags.brand_category_label
      : "",
    CREATE_BRAND_INITIAL_CATEGORY,
  );
  const configuredTemplateTerms = useMemo(
    () =>
      resolveConfiguredOfferPolicyTerms(
        policyCategoryId,
        createOwnCategoryName,
        policyCategories,
        policiesList,
      ),
    [policyCategoryId, createOwnCategoryName, policyCategories, policiesList],
  );
  // #4968 H1: what the member app shows for that category once the brand
  // stores no text (English first, never the extra terms).
  const memberShownTemplateTerms = resolveConfiguredOfferPolicyTerms(
    policyCategoryId,
    createOwnCategoryName,
    policyCategories,
    memberShownPoliciesList,
  );
  const effectiveTemplateTerms = templateTermsTouched
    ? templateTerms
    : configuredTemplateTerms;

  const legacyBrandCategoryLabel = useMemo(() => {
    const cur = offerDisplayTags.brand_category_label.trim();
    if (!cur) return null;
    if (categoriesForTagSelect.some((c) => c.name === cur)) return null;
    return cur;
  }, [offerDisplayTags.brand_category_label, categoriesForTagSelect]);

  const offerTagPreviewChips = useMemo(
    () =>
      buildCreateBrandTagPreviewChips(
        offerDisplayTags,
        CREATE_BRAND_INITIAL_CATEGORY,
      ),
    [offerDisplayTags],
  );

  const logoPreview = useObjectUrl(logoFile);
  const bannerPreview = useObjectUrl(bannerFile);

  // #519 — the default lookup slug no longer depends on country (always the "_in"
  // market suffix), so the sync effect only tracks the brand name.
  useEffect(() => {
    if (!syncLookupFromBrandCountry) return;
    queueMicrotask(() => {
      setLookupValue(defaultLookupFromBrandAndCountry(brandName));
    });
  }, [syncLookupFromBrandCountry, brandName]);

  const applyLookupDefaultOnce = () => {
    const name = brandName.trim();
    if (!name) {
      toast.error("Enter a brand name first.");
      return;
    }
    setLookupValue(defaultLookupFromBrandAndCountry(brandName));
  };

  // #519 — add/remove country chips for the country-specific availability list.
  const addCountry = (value: string) => {
    if (!value) return;
    setCountries((prev) => (prev.includes(value) ? prev : [...prev, value]));
  };
  const removeCountry = (value: string) => {
    setCountries((prev) => prev.filter((c) => c !== value));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageBrands) return;
    const name = brandName.trim();
    const link = trackingLink.trim();
    if (!name) {
      toast.error("Brand name is required.");
      return;
    }
    if (!link) {
      toast.error("Affiliate tracking URL is required.");
      return;
    }
    // #519 — a country-specific brand must target at least one country.
    if (!isGlobal && countries.length === 0) {
      toast.error(
        "Select at least one country, or choose Global availability.",
      );
      return;
    }

    const tags = offerDisplayTags;
    if (tags.expire_in_days_enabled) {
      const n = tags.expire_in_days;
      if (n == null || Number.isNaN(n) || n < 1) {
        toast.error(
          'Set a positive number of days for "Expire in X days", or turn that tag off.',
        );
        return;
      }
    }

    let commission_store: number | null = null;
    if (commissionEntryMode === "manual") {
      const cp = commissionPercentInput.trim();
      if (cp) {
        const n = parseFloat(cp);
        if (Number.isNaN(n)) {
          toast.error("Commission % must be a number.");
          return;
        }
        commission_store = n;
      }
    } else {
      // Auto: the admin types the raw partner %; the saved commission is the
      // net after the platform fee (Fee Structure rate).
      const raw = commissionRawInput.trim();
      if (raw) {
        const n = Number(raw);
        if (!Number.isFinite(n)) {
          toast.error("Raw commission % must be a number.");
          return;
        }
        commission_store = applyPlatformFee(n, feePercent);
      }
    }

    // Off sends no cap (the server stores none, so the platform-wide safety
    // cap applies). On must be a real amount above 0: never parseFloat, which
    // read "5abc" as 5.
    let max_cap: number | null = null;
    if (maxCapOn) {
      max_cap = parseMaxCapAmount(maxCapInput);
      if (max_cap == null) {
        // A comma is never a digit or a dot: it gets its own message.
        toast.error(
          maxCapHasComma(maxCapInput)
            ? MAX_CAP_USE_DOT_MESSAGE
            : MAX_CAP_REQUIRED_MESSAGE,
        );
        return;
      }
    }

    // Auto rows recompute their net from the raw % with the fee that is
    // current NOW — the commission_info baked at typing time may predate the
    // Fee Structure fetch resolving (30% fallback window).
    const productTypeRows = allProductTypes
      ? []
      : finalizeProductTypeRows(productTypes, feePercent);

    const formData = new FormData();
    formData.append("brand_name", name);
    formData.append("affiliate_network_id", affiliateNetworkId);
    formData.append("affiliate_tracking_link", link);
    // #519 — comma-separated; API + table split/trim on comma.
    formData.append("countries", countries.join(", ") || "Thailand");
    formData.append("currency", currency);
    formData.append("deeplink_store_id", deeplinkStoreId);
    formData.append("commission_entry_mode", commissionEntryMode);
    if (commission_store != null) {
      formData.append("commission_store", String(commission_store));
    }
    formData.append("all_product_types", String(allProductTypes));
    formData.append("product_types", JSON.stringify(productTypeRows));
    if (max_cap != null) formData.append("max_cap", String(max_cap));
    formData.append("note_to_user", noteToUser.trim());
    // #728/#724: the Switch gates whether a category applies; clear the label
    // when it is off, then the shared rule keeps enabled ⟺ label present.
    const normalizedDisplayTags = normalizeBrandCategoryTags({
      ...offerDisplayTags,
      brand_category_label: offerDisplayTags.brand_category_enabled
        ? offerDisplayTags.brand_category_label
        : "",
    });
    formData.append(
      "offer_display_tags",
      JSON.stringify(normalizedDisplayTags),
    );
    formData.append(
      "policy_category_id",
      policyMode === "custom" ? CUSTOM_POLICY_CATEGORY_ID : policyCategoryId,
    );
    // #4968: a new brand on a category's terms stores nothing when the text is
    // exactly what the member app shows for the category, so it follows the
    // category. Any other text (an edit, or a preview the app would show in
    // another language or without its extra terms) is the brand's own (H1).
    formData.append(
      "custom_terms",
      policyMode === "custom"
        ? customTerms
        : templateTermsToStore(
            effectiveTemplateTerms,
            memberShownTemplateTerms,
          ),
    );
    const persistGlobal = mayMutateGlobal && isGlobal;
    formData.append("is_global", String(persistGlobal));
    formData.append("is_platform", String(isPlatform));
    if (persistGlobal) {
      // default_country is only relevant for global brands; sending it for country-specific
      // brands would be misleading (the single-country variant is implicitly the default).
      // The picker was removed (#274) but the field is still sent: the API keeps a
      // denormalized copy on the offer doc (real routing uses Brand.default_country) and
      // BrandService requires it for global brands — Thailand is the fixed fallback.
      formData.append("default_country", "Thailand");
    }

    const desc = description.trim();
    if (desc) formData.append("description", desc);
    const lookup = lookupValue.trim();
    if (lookup) formData.append("lookup_value", lookup);
    if (logoFile) formData.append("logo_desktop", logoFile);
    if (bannerFile) formData.append("banner", bannerFile);

    formData.append("tracking_period_mode", trackingPeriodMode);
    if (trackingPeriodMode === "manual") {
      const manualDays = resolveManualTrackingPeriodDays({
        flow_type: flowType,
        tracking_days: trackingDays,
        confirm_days: confirmDays,
      });
      if (!manualDays) {
        toast.error(
          flowType === "two_step"
            ? `Enter a whole combined day count between ${MIN_TRACKING_PERIOD_DAYS} and ${MAX_TRACKING_PERIOD_DAYS}.`
            : `Enter whole day counts between ${MIN_TRACKING_PERIOD_DAYS} and ${MAX_TRACKING_PERIOD_DAYS} for both windows.`,
        );
        return;
      }
      formData.append("tracking_days", String(manualDays.tracking_days));
      formData.append("confirm_days", String(manualDays.confirm_days));
    }
    formData.append("flow_type", flowType);
    formData.append("tracking_subtitle", trackingSubtitle ?? "");
    formData.append("confirm_subtitle", confirmSubtitle ?? "");

    setSubmitting(true);
    try {
      await apiClient.createBrandFromAffiliate(formData);
      void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
      void queryClient.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
      if (addAnotherCountry) {
        toast.success(
          `${name} (${countries.join(", ")}) saved. Add another country variant.`,
        );
        resetCountryVariantFields();
        // Scroll back to the country select so the admin can immediately fill the next variant.
        if (typeof window !== "undefined") {
          document
            .getElementById("create-brand-country")
            ?.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } else {
        toast.success(`Brand "${name}" created, switched off.`);
        router.push("/brands");
      }
    } catch (err: unknown) {
      toast.error(getApiErrorMessage(err, "Could not create brand."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-2xl border border-gray-200 bg-white p-6 sm:p-8 dark:border-gray-800 dark:bg-white/[0.03]">
      <h1 className="text-lg font-semibold text-gray-900 dark:text-white">
        Create brand from affiliate
      </h1>
      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
        Register a merchant line using the partner tracking URL and choose the
        advertiser store used in tracking links (same as offer edit / Commission
        Management). The GoGoCash app tracking link is auto-generated from the
        affiliate URL on save.
      </p>
      {!canManageBrands ? (
        <p className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:border-gray-800 dark:bg-gray-900 dark:text-gray-300">
          You do not have permission to create brands. Ask an admin with Brands
          Management access to create or update offers.
        </p>
      ) : null}
      <form onSubmit={handleSubmit} className="mt-6 max-w-4xl space-y-4">
        <fieldset
          disabled={!canManageBrands}
          className="space-y-4 disabled:opacity-60"
        >
          <FormSectionJumpNav
            links={CREATE_BRAND_JUMP_LINKS.filter(
              (link) =>
                link.id !== "create-brand-section-product" || !allProductTypes,
            )}
            ariaLabel="Jump to create brand sections"
            className="border-b border-gray-200/90 pb-3 dark:border-gray-800/90"
          />

          <section
            id="create-brand-section-setup"
            className={`space-y-4 ${SCROLL_CLASS}`}
          >
            <div>
              <label
                htmlFor="create-brand-name"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Brand name <span className="text-red-500">*</span>
              </label>
              <input
                id="create-brand-name"
                type="text"
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                placeholder="e.g. New Partner TH"
                autoComplete="off"
              />
            </div>
            <div>
              <label
                htmlFor="create-brand-network"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Affiliate network <span className="text-red-500">*</span>
              </label>
              <select
                id="create-brand-network"
                value={affiliateNetworkId}
                onChange={(e) => setAffiliateNetworkId(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              >
                {AFFILIATE_NETWORKS.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="create-brand-store"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Advertiser (tracking link store)
              </label>
              {/* input+datalist, matching Edit Brand: `store=` is written through
                verbatim and not validated by the API, so a brand-new network
                advertiser must be enterable without shipping a code change. */}
              <input
                id="create-brand-store"
                list="create-brand-store-options"
                value={deeplinkStoreId}
                placeholder="global"
                onChange={(e) => setDeeplinkStoreId(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                autoComplete="off"
              />
              <datalist id="create-brand-store-options">
                {mergeDeeplinkStoreOptions({ currentId: deeplinkStoreId }).map(
                  (s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ),
                )}
              </datalist>
            </div>
            <div>
              <label
                htmlFor="create-brand-tracking"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Affiliate tracking URL <span className="text-red-500">*</span>
              </label>
              <input
                id="create-brand-tracking"
                type="url"
                value={trackingLink}
                onChange={(e) => setTrackingLink(e.target.value)}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                placeholder="https://…"
              />
            </div>
            <div>
              <p className="block text-sm font-medium text-gray-700 dark:text-gray-300">
                GoGoCash app tracking link
              </p>
              <p className="mt-1.5 rounded-lg border border-dashed border-gray-300 bg-gray-50 px-3 py-2.5 text-xs text-gray-500 dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-400">
                Auto-generated from the affiliate tracking URL on save — no
                manual entry needed. (Replaces the old manually-mapped app
                tracking link.)
              </p>
            </div>

            <div className="sm:max-w-xs">
              <label
                htmlFor="create-brand-currency"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Currency
              </label>
              <input
                id="create-brand-currency"
                type="text"
                value={currency}
                onChange={(e) =>
                  setCurrency(e.target.value.toUpperCase().slice(0, 8))
                }
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                placeholder="THB"
              />
            </div>

            {/* Brand visibility — controls whether this brand is shown to customers in other countries. */}
            <div className="rounded-lg border border-gray-200 bg-gray-50/50 p-4 dark:border-gray-800 dark:bg-white/[0.02]">
              <FieldLabel
                label="Availability"
                description="Country-specific brands are hidden from customers in other countries. Global brands appear worldwide; customers without a dedicated country variant always fall back to the Thailand tracking link."
              />
              <div className="mt-3 space-y-2">
                <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-gray-100/50 dark:hover:bg-gray-800/40">
                  <input
                    type="radio"
                    name="create-brand-availability"
                    checked={!isGlobal}
                    onChange={() => setIsGlobal(false)}
                    className="text-brand-600 focus:ring-brand-500 mt-0.5 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                  />
                  <span className="text-sm">
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      Country-specific
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      Only customers whose country is one of{" "}
                      {countries.length > 0
                        ? countries.join(", ")
                        : "(none yet)"}{" "}
                      will see this brand. Customers in other countries
                      won&apos;t see it on home, search, or category pages.
                    </span>
                  </span>
                </label>
                {!isGlobal && (
                  <div className="mt-2 ml-7 space-y-2">
                    <label
                      htmlFor="create-brand-country"
                      className="block text-xs font-medium text-gray-700 dark:text-gray-300"
                    >
                      Countries (which countries this brand applies to)
                    </label>
                    {countries.length > 0 ? (
                      <div
                        className="flex flex-wrap gap-2"
                        data-testid="create-brand-country-chips"
                      >
                        {countries.map((c) => (
                          <span
                            key={c}
                            className="inline-flex items-center gap-1.5 rounded-full bg-gray-200 py-1 pr-1 pl-3 text-xs font-medium text-gray-800 dark:bg-white/[0.03] dark:text-gray-100"
                          >
                            {c}
                            <button
                              type="button"
                              aria-label={`Remove ${c}`}
                              onClick={() => removeCountry(c)}
                              className="flex h-4 w-4 items-center justify-center rounded-full text-gray-500 hover:bg-gray-300 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-gray-600 dark:hover:text-white"
                            >
                              &times;
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-red-500">
                        Select at least one country.
                      </p>
                    )}
                    <select
                      id="create-brand-country"
                      value=""
                      onChange={(e) => addCountry(e.target.value)}
                      className="w-full max-w-sm rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                    >
                      <option value="">Add a country…</option>
                      {countryOptions
                        .filter((c) => !countries.includes(c.value))
                        .map((c) => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
                {mayMutateGlobal ? (
                  <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-gray-100/50 dark:hover:bg-gray-800/40">
                    <input
                      type="radio"
                      name="create-brand-availability"
                      checked={isGlobal}
                      onChange={() => setIsGlobal(true)}
                      className="text-brand-600 focus:ring-brand-500 mt-0.5 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                    />
                    <span className="text-sm">
                      <span className="font-medium text-gray-800 dark:text-gray-200">
                        Global / worldwide
                      </span>
                      <span className="block text-xs text-gray-500 dark:text-gray-400">
                        Every customer sees this brand. Customers from countries
                        without a dedicated variant are routed to the Thailand
                        tracking link (the fixed fallback).
                      </span>
                    </span>
                  </label>
                ) : null}
              </div>
            </div>

            {/* Brand type — single brand vs marketplace/platform. Drives the
              brand-detail related-suggestions rail (#503). */}
            <div className="rounded-lg border border-gray-200 bg-gray-50/50 p-4 dark:border-gray-800 dark:bg-white/[0.02]">
              <FieldLabel
                label="Brand type"
                description="Platform brands are marketplaces (Shopee, Lazada, TikTok Shop) whose related suggestions show the platform's own shops and products. Single brands suggest similar brands instead."
              />
              <div className="mt-3 space-y-2">
                <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-gray-100/50 dark:hover:bg-gray-800/40">
                  <input
                    type="radio"
                    name="create-brand-type"
                    checked={!isPlatform}
                    onChange={() => setIsPlatform(false)}
                    className="text-brand-600 focus:ring-brand-500 mt-0.5 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                  />
                  <span className="text-sm">
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      Single brand
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      Provides its own specific products and services. Related
                      suggestions show similar brands.
                    </span>
                  </span>
                </label>
                <label className="flex cursor-pointer items-start gap-3 rounded-md p-2 hover:bg-gray-100/50 dark:hover:bg-gray-800/40">
                  <input
                    type="radio"
                    name="create-brand-type"
                    checked={isPlatform}
                    onChange={() => setIsPlatform(true)}
                    className="text-brand-600 focus:ring-brand-500 mt-0.5 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                  />
                  <span className="text-sm">
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      Platform / marketplace
                    </span>
                    <span className="block text-xs text-gray-500 dark:text-gray-400">
                      Shopee, Lazada, TikTok Shop, etc. Related suggestions show
                      the platform&apos;s own shops and products.
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="create-brand-lookup"
                  className="text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  Lookup slug (optional)
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <label
                    htmlFor="create-brand-sync-lookup"
                    className="flex cursor-pointer items-center gap-2 text-xs text-gray-600 dark:text-gray-400"
                  >
                    <input
                      id="create-brand-sync-lookup"
                      type="checkbox"
                      checked={syncLookupFromBrandCountry}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setSyncLookupFromBrandCountry(on);
                        if (on) {
                          setLookupValue(
                            defaultLookupFromBrandAndCountry(brandName),
                          );
                        }
                      }}
                      className="text-brand-600 focus:ring-brand-500 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                    />
                    <span>Default: brand + country (e.g. apple_th)</span>
                  </label>
                  <button
                    type="button"
                    onClick={applyLookupDefaultOnce}
                    disabled={syncLookupFromBrandCountry}
                    className="text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Apply once
                  </button>
                </div>
              </div>
              <input
                id="create-brand-lookup"
                type="text"
                value={lookupValue}
                onChange={(e) => setLookupValue(e.target.value)}
                readOnly={syncLookupFromBrandCountry}
                aria-describedby="create-brand-lookup-hint"
                title={
                  syncLookupFromBrandCountry
                    ? "Uncheck “Default: brand + country” to edit manually"
                    : undefined
                }
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 read-only:bg-gray-50 read-only:text-gray-700 dark:border-gray-600 dark:bg-gray-900 dark:text-white dark:read-only:bg-gray-800 dark:read-only:text-gray-200"
                placeholder="bangkok_airways_in — used in app open URLs"
              />
              <p
                id="create-brand-lookup-hint"
                className="mt-1 text-xs text-gray-500 dark:text-gray-400"
              >
                With the default option on, the slug stays{" "}
                <code className="rounded bg-gray-100 px-1 py-0.5 text-[0.7rem] dark:bg-white/[0.02]">
                  brandname_in
                </code>{" "}
                (lowercase, non-alphanumeric → underscore, international{" "}
                <code className="rounded bg-gray-100 px-1 py-0.5 text-[0.7rem] dark:bg-white/[0.02]">
                  _in
                </code>{" "}
                suffix) and updates when the brand name changes.
              </p>
            </div>
          </section>

          <section
            id="create-brand-section-brand"
            className={`space-y-4 ${SCROLL_CLASS}`}
          >
            <h2 className="text-sm font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Brand &amp; offer
            </h2>
            <p className="text-head-sm-desc">
              New programmes start switched off. Turn one on from the brand page
              once its member rate and programme rules are set.
            </p>

            <div className="min-w-0">
              <FieldLabel
                label="Commission (%)"
                description={
                  commissionEntryMode === "auto"
                    ? `Auto applying with ${feePercent}% fee: type the raw partner % and the user-facing % (after the ${feePercent}% fee) is computed and saved when you create the brand.`
                    : `Maximum % offered to users. Enter the value already reduced by ${feePercent}% from the affiliate partner rate.`
                }
              />
              {feeIsFallback ? (
                <p className="mb-2 text-xs text-amber-600 dark:text-amber-400">
                  Fee Structure rate unavailable — using the {feePercent}%
                  default until it loads.
                </p>
              ) : null}
              <div className="mb-2 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  type="button"
                  variant={
                    commissionEntryMode === "manual" ? "primary" : "outline"
                  }
                  onClick={() => {
                    setCommissionEntryMode("manual");
                    setCommissionRawInput("");
                  }}
                  className="touch-manipulation"
                >
                  Manual
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant={
                    commissionEntryMode === "auto" ? "primary" : "outline"
                  }
                  onClick={() => {
                    setCommissionEntryMode("auto");
                    setCommissionPercentInput("");
                  }}
                  className="touch-manipulation"
                >
                  {`Auto applying with ${feePercent}% fee`}
                </Button>
              </div>
              {commissionEntryMode === "auto" ? (
                <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
                  <div className="min-w-0">
                    <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                      Raw %
                    </p>
                    <Input
                      type="text"
                      inputMode="decimal"
                      name="commission_raw"
                      value={commissionRawInput}
                      onChange={(e) => setCommissionRawInput(e.target.value)}
                      placeholder="e.g. 0.29"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                      % after {feePercent}% fee
                    </p>
                    <Input
                      type="text"
                      name="commission_store"
                      value={autoCommissionNet ?? ""}
                      disabled
                      placeholder="—"
                    />
                  </div>
                </div>
              ) : (
                <Input
                  type="text"
                  inputMode="decimal"
                  value={commissionPercentInput}
                  onChange={(e) => setCommissionPercentInput(e.target.value)}
                  placeholder="e.g. 0.29"
                />
              )}
              <div className="mt-3">
                <Switch
                  key={`create-brand-all-pt-${allProductTypes ? "1" : "0"}`}
                  label="All product types"
                  defaultChecked={allProductTypes}
                  onChange={(on) => {
                    setAllProductTypes(on);
                    // Per-row mode opens an empty draft frame (FormOffer pattern);
                    // committed rows stay in ProductTypeTable only after Add.
                    if (!on) {
                      setProductTypeDraft(EMPTY_CREATE_BRAND_PT_DRAFT);
                      setEditingProductIndex(null);
                    } else {
                      setProductTypes([]);
                      setProductTypeDraft(EMPTY_CREATE_BRAND_PT_DRAFT);
                      setEditingProductIndex(null);
                    }
                  }}
                />
                <p className="mt-0.5 ml-6 text-xs text-gray-500 dark:text-gray-400">
                  Use one commission rate and tracking link for all lines. Turn
                  off to add per-row names and commission.
                </p>
              </div>
            </div>
          </section>

          <section
            id="create-brand-section-product"
            className={`space-y-4 ${SCROLL_CLASS} ${
              allProductTypes ? "hidden" : ""
            }`}
          >
            <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <h2 className="text-sm font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                Product Type
              </h2>
              <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center sm:justify-end sm:gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  type="button"
                  onClick={() => {
                    setProductTypeDraft(EMPTY_CREATE_BRAND_PT_DRAFT);
                    setEditingProductIndex(null);
                  }}
                  disabled={allProductTypes}
                  className="min-h-11 w-full touch-manipulation sm:w-auto sm:shrink-0"
                >
                  Add
                </Button>
                <Button
                  size="sm"
                  type="button"
                  disabled={!formDirty}
                  onClick={() =>
                    toast.success(
                      "Product type rows are included when you click Create brand below.",
                    )
                  }
                  className="min-h-11 w-full touch-manipulation sm:w-auto sm:shrink-0"
                >
                  Save changes
                </Button>
              </div>
            </div>
            <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
              {allProductTypes ? (
                "Turn off “All product types” under Commission (%) to add per-line names and commission."
              ) : (
                <>
                  Fill the draft below, click{" "}
                  <span className="font-medium">Add</span> to commit a line into
                  the table, then use{" "}
                  <span className="font-medium">Create brand</span> below to
                  persist.
                </>
              )}
            </p>
            {!allProductTypes ? (
              <div className="space-y-4">
                <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="min-w-0">
                      <label
                        htmlFor="create-brand-pt-draft-name"
                        className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        Product type name
                      </label>
                      <Input
                        id="create-brand-pt-draft-name"
                        type="text"
                        placeholder="e.g. Electronics"
                        value={productTypeDraft.name}
                        onChange={(e) =>
                          setProductTypeDraft((d) => ({
                            ...d,
                            name: e.target.value,
                          }))
                        }
                        autoComplete="off"
                        enterKeyHint="next"
                        className="min-h-11 w-full min-w-0 touch-manipulation !text-base sm:!text-sm"
                      />
                    </div>
                    <div className="min-w-0">
                      <label
                        htmlFor="create-brand-pt-draft-description"
                        className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                      >
                        Product description
                      </label>
                      <Input
                        id="create-brand-pt-draft-description"
                        type="text"
                        placeholder="e.g. Phones, laptops & accessories"
                        value={productTypeDraft.description ?? ""}
                        onChange={(e) =>
                          setProductTypeDraft((d) => ({
                            ...d,
                            description: e.target.value,
                          }))
                        }
                        autoComplete="off"
                        enterKeyHint="next"
                        className="min-h-11 w-full min-w-0 touch-manipulation !text-base sm:!text-sm"
                      />
                    </div>
                  </div>
                  <div className="mt-4">
                    <p className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300">
                      Commission
                    </p>
                    <div className="mb-2 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        type="button"
                        variant={
                          (productTypeDraft.entry_mode ?? "manual") === "manual"
                            ? "primary"
                            : "outline"
                        }
                        onClick={() =>
                          setProductTypeDraft((d) => ({
                            ...d,
                            entry_mode: "manual",
                          }))
                        }
                        className="touch-manipulation"
                      >
                        Manual
                      </Button>
                      <Button
                        size="sm"
                        type="button"
                        variant={
                          productTypeDraft.entry_mode === "auto"
                            ? "primary"
                            : "outline"
                        }
                        onClick={() =>
                          setProductTypeDraft((d) => ({
                            ...d,
                            entry_mode: "auto",
                            commission_raw: "",
                            commission_info: "",
                          }))
                        }
                        className="touch-manipulation"
                      >
                        {`Auto applying with ${feePercent}% fee`}
                      </Button>
                    </div>
                    {(productTypeDraft.entry_mode ?? "manual") === "auto" ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <Input
                          id="create-brand-pt-draft-raw"
                          type="text"
                          placeholder="Raw %"
                          ariaLabel="Raw %"
                          value={productTypeDraft.commission_raw ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            const net = netCommissionFromRaw(v, feePercent);
                            setProductTypeDraft((d) => ({
                              ...d,
                              commission_raw: v,
                              commission_info: net === "" ? "" : `${net}%`,
                            }));
                          }}
                          autoComplete="off"
                          className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                        />
                        <Input
                          id="create-brand-pt-draft-net"
                          type="text"
                          placeholder={`% after ${feePercent}% fee`}
                          ariaLabel={`% after ${feePercent}% fee`}
                          value={(() => {
                            const net = netCommissionFromRaw(
                              productTypeDraft.commission_raw ?? "",
                              feePercent,
                            );
                            return net === "" ? "" : `${net}%`;
                          })()}
                          disabled
                          className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                        />
                      </div>
                    ) : (
                      <TextArea
                        id="create-brand-pt-draft-commission"
                        rows={1}
                        placeholder="e.g. 5% on new customers"
                        value={productTypeDraft.commission_info}
                        onChange={(v) =>
                          setProductTypeDraft((d) => ({
                            ...d,
                            commission_info: v,
                          }))
                        }
                        className="h-11 max-h-11 min-h-11 touch-manipulation resize-none overflow-y-auto !text-base !text-gray-800 placeholder:text-gray-400 sm:!text-sm dark:!text-white/90"
                      />
                    )}
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      type="button"
                      onClick={cancelProductTypeDraft}
                      className="touch-manipulation"
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      onClick={commitProductTypeDraft}
                      disabled={productTypeDraft.name.trim() === ""}
                      className="touch-manipulation"
                    >
                      {editingProductIndex !== null ? "Update" : "Add"}
                    </Button>
                  </div>
                </div>

                <ProductTypeTable
                  title="Added product type list"
                  rows={productTypes}
                  editingIndex={editingProductIndex}
                  onReorder={reorderProductTypeRow}
                  onEdit={editProductTypeRow}
                  onDelete={deleteProductTypeRow}
                />
              </div>
            ) : null}
          </section>

          <section
            id="create-brand-section-offer-copy"
            className={`space-y-4 ${SCROLL_CLASS}`}
          >
            <div className="flex items-start gap-3">
              <Switch
                label=""
                ariaLabel="Max cap"
                checked={maxCapOn}
                onChange={(on) => {
                  setMaxCapOn(on);
                  if (!on) setMaxCapInput("");
                }}
              />
              <div className="min-w-0 flex-1">
                <FieldLabel
                  label="Max cap"
                  description={`The most a customer can earn from one purchase, after the ${feePercent}% fee.`}
                />
                {maxCapOn ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <div className="w-[220px] max-w-full">
                        <Input
                          id="create-brand-max-cap"
                          type="text"
                          inputMode="decimal"
                          name="max_cap"
                          ariaLabel="Max cap amount"
                          value={maxCapInput}
                          onChange={(e) => {
                            // Digits and one dot, up to 2 decimals. A comma is
                            // shown as typed and refused on Create.
                            const next = takeMaxCapTyped(
                              maxCapInput,
                              e.target.value.trim(),
                            );
                            setMaxCapInput(next);
                          }}
                        />
                      </div>
                      <span
                        data-testid="create-brand-max-cap-currency"
                        className="text-head-sm inline-flex h-11 w-24 items-center rounded-lg border border-gray-300 bg-gray-50 px-3.5 text-gray-600 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-400"
                      >
                        {capCurrency}
                      </span>
                    </div>
                    {maxCapHasComma(maxCapInput) ? (
                      <p className="text-head-sm mt-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                        {MAX_CAP_USE_DOT_MESSAGE}
                      </p>
                    ) : null}
                    <p className="text-head-sm-desc mt-1.5 text-gray-600 dark:text-gray-400">
                      Follows the Currency above: THB when the shop pays in THB,
                      USD for any other currency.
                    </p>
                  </>
                ) : (
                  <p className="text-head-sm mt-2 text-gray-600 dark:text-gray-400">
                    {MAX_CAP_OFF_COPY}
                  </p>
                )}
              </div>
            </div>

            <div>
              <FieldLabel
                label="Note to user"
                description="Optional message shown to customers in the app for this offer (e.g. promo timing, eligibility). Leave empty to hide."
              />
              <TextArea
                rows={4}
                placeholder="e.g. Bonus cashback until 31 Dec · new users only"
                value={noteToUser}
                onChange={setNoteToUser}
                className="min-h-[5.5rem] resize-y !text-base !text-gray-800 placeholder:text-gray-400 sm:!text-sm dark:!text-white/90"
              />
            </div>
          </section>

          <div
            id="create-brand-section-merch"
            className={`border-brand-200/80 bg-brand-50/50 dark:border-brand-800/60 dark:bg-brand-950/25 rounded-xl border border-dashed p-4 ${SCROLL_CLASS}`}
          >
            <h3 className="text-brand-900 dark:text-brand-100 text-sm font-semibold">
              Commission info from partner
            </h3>
            <p className="text-brand-800/80 dark:text-brand-200/80 mt-1 text-xs">
              Structured terms as supplied by the partner or affiliate network.
              This does not change when you edit “Commission (%)” or “Max cap”
              above — partner max cap is separate and read-only here. Values
              appear after the offer is synced with a feed; new brands show
              placeholders until then.
            </p>
            <dl className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Tracking model
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  CPS
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Min / Max
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  —
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Max cap (partner)
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  —
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Currency (partner)
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {currency.trim() || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Validation terms
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  —
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Payment terms
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  —
                </dd>
              </div>
            </dl>

            <div className="border-brand-200/70 dark:border-brand-800/50 mt-6 border-t pt-5">
              <h3 className="text-brand-900 dark:text-brand-100 text-sm font-semibold">
                Offer tags (merchandising)
              </h3>
              <p className="text-brand-800/80 dark:text-brand-200/80 mt-1 text-xs">
                Optional labels for the offer card in the app: category, promos,
                and expiry messaging. Editable here; unrelated to partner rates
                above.
              </p>
              {offerTagPreviewChips.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {offerTagPreviewChips.map((c, i) => (
                    <span
                      key={`create-brand-tag-preview-${i}`}
                      className="text-brand-900 dark:bg-brand-950/60 dark:text-brand-100 rounded-full bg-white/90 px-2.5 py-1 text-xs font-medium shadow-sm"
                    >
                      {c}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-brand-800/70 dark:text-brand-200/70 mt-2 text-xs">
                  No tags enabled — use the toggles below to show pills in the
                  app.
                </p>
              )}

              <div className="mt-4 space-y-5">
                <div>
                  <Switch
                    key={`create-brand-odt-brand-${offerDisplayTags.brand_category_enabled}`}
                    label="Brand category"
                    defaultChecked={offerDisplayTags.brand_category_enabled}
                    onChange={(e) =>
                      setOfferDisplayTags((prev) => ({
                        ...prev,
                        brand_category_enabled: e,
                      }))
                    }
                  />
                  <p className="mt-0.5 ml-6 text-xs text-gray-600 dark:text-gray-400">
                    Partner feed category:{" "}
                    <span className="font-medium text-gray-800 dark:text-gray-200">
                      {CREATE_BRAND_INITIAL_CATEGORY}
                    </span>
                    . Pick a system category below, or leave “Use partner feed”
                    so the tag uses that value.
                  </p>
                  {offerDisplayTags.brand_category_enabled ? (
                    <div className="mt-2 ml-6 max-w-xl">
                      <label
                        htmlFor="create-brand-tag-brand-category"
                        className="sr-only"
                      >
                        Brand category tag
                      </label>
                      <select
                        id="create-brand-tag-brand-category"
                        className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                        value={offerDisplayTags.brand_category_label}
                        onChange={(e) =>
                          setOfferDisplayTags((prev) => ({
                            ...prev,
                            brand_category_label: e.target.value,
                          }))
                        }
                        disabled={policyCategoriesPending}
                      >
                        <option value="">
                          Use partner feed ({CREATE_BRAND_INITIAL_CATEGORY})
                        </option>
                        {legacyBrandCategoryLabel ? (
                          <option value={legacyBrandCategoryLabel}>
                            {legacyBrandCategoryLabel} (not in category list —
                            choose a listed value to replace)
                          </option>
                        ) : null}
                        {categoriesForTagSelect.map((cat) => (
                          <option key={cat._id} value={cat.name}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                      {policyCategoriesPending ? (
                        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                          Loading categories…
                        </p>
                      ) : categoriesForTagSelect.length === 0 ? (
                        <NoData className="mt-1">
                          No categories yet. Manage them under Policy Management
                          (Brands → Policy tab), or use the partner feed.
                        </NoData>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div>
                  <Switch
                    key={`create-brand-odt-xc-${offerDisplayTags.extra_cashback_tag}`}
                    label="Extra cashback"
                    defaultChecked={offerDisplayTags.extra_cashback_tag}
                    onChange={(e) =>
                      setOfferDisplayTags((prev) => ({
                        ...prev,
                        extra_cashback_tag: e,
                      }))
                    }
                  />
                  <p className="mt-0.5 ml-6 text-xs text-gray-600 dark:text-gray-400">
                    Show an “extra cashback” style promo tag (separate from
                    Upsize in the offer editor).
                  </p>
                </div>

                <div>
                  <Switch
                    key={`create-brand-odt-grab-${offerDisplayTags.grab_coupon_tag}`}
                    label="Grab Coupon"
                    defaultChecked={offerDisplayTags.grab_coupon_tag}
                    onChange={(e) =>
                      setOfferDisplayTags((prev) => ({
                        ...prev,
                        grab_coupon_tag: e,
                      }))
                    }
                  />
                  <p className="mt-0.5 ml-6 text-xs text-gray-600 dark:text-gray-400">
                    Highlight that users can claim a Grab-related coupon for
                    this offer.
                  </p>
                </div>

                <div>
                  <Switch
                    key={`create-brand-odt-exp-${offerDisplayTags.expire_in_days_enabled}`}
                    label="Expire in X days"
                    defaultChecked={offerDisplayTags.expire_in_days_enabled}
                    onChange={(e) =>
                      setOfferDisplayTags((prev) => ({
                        ...prev,
                        expire_in_days_enabled: e,
                      }))
                    }
                  />
                  <p className="mt-0.5 ml-6 text-xs text-gray-600 dark:text-gray-400">
                    Shows “Expire in {"{n}"} days” on the card. Set the number
                    when enabled.
                  </p>
                  {offerDisplayTags.expire_in_days_enabled ? (
                    <div className="mt-2 ml-6 flex max-w-md flex-wrap items-center gap-2">
                      <span className="text-sm text-gray-600 dark:text-gray-400">
                        Expire in
                      </span>
                      <Input
                        type="number"
                        name="create-brand-offer-tag-expire-days"
                        min="1"
                        className="w-24"
                        value={
                          offerDisplayTags.expire_in_days == null
                            ? ""
                            : String(offerDisplayTags.expire_in_days)
                        }
                        onChange={(e) => {
                          const v = e.target.value;
                          setOfferDisplayTags((prev) => ({
                            ...prev,
                            expire_in_days: v === "" ? null : Number(v),
                          }));
                        }}
                        autoComplete="off"
                      />
                      <span className="text-sm text-gray-600 dark:text-gray-400">
                        days
                      </span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>

          <section
            id="create-brand-section-policy"
            className={`space-y-3 rounded-xl border border-gray-200 bg-gray-50/80 p-4 dark:border-gray-800 dark:bg-white/[0.02] ${SCROLL_CLASS}`}
          >
            <h2 className="text-sm font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Terms &amp; conditions (policy)
            </h2>
            <OfferPolicyModeSwitch
              aria-label="Policy authoring mode"
              templateLabel="Provided Template"
              customLabel="Custom Writing"
              mode={policyMode}
              onChange={setPolicyMode}
            />

            {policyMode === "template" ? (
              <div className="space-y-3 border-t border-gray-200 pt-4 dark:border-gray-600">
                <FieldLabel
                  label="Which category policy applies"
                  description="Pick the category whose terms you configured under Policy Management. “Automatic” uses this offer’s own category label."
                />
                <select
                  id="create-brand-policy-category"
                  className="w-full max-w-xl rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                  value={policyCategoryId}
                  onChange={(e) => {
                    const nextCategoryId = e.target.value;
                    setPolicyCategoryId(nextCategoryId);
                    setTemplateTermsTouched(false);
                    setTemplateTerms(
                      resolveConfiguredOfferPolicyTerms(
                        nextCategoryId,
                        createOwnCategoryName,
                        policyCategories,
                        policiesList,
                      ),
                    );
                  }}
                >
                  <option value="">
                    Automatic — use offer category ({createOwnCategoryName})
                  </option>
                  {policyCategoriesSorted.map((cat) => {
                    const hasPolicy = Boolean(policiesList[cat._id]?.trim());
                    return (
                      <option key={cat._id} value={cat._id}>
                        {cat.name}
                        {hasPolicy ? " — T&C configured" : " — no T&C yet"}
                      </option>
                    );
                  })}
                </select>

                {!configuredTemplateTerms ? (
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
                    No T&amp;C configured for this category yet — edit it under
                    Policy Management, or switch to Custom Writing.
                  </p>
                ) : (
                  <div>
                    <FieldLabel
                      label="Template preview (editable)"
                      description="If this is exactly the text the app shows for the category, nothing is saved and the brand follows the category, later edits included. Otherwise this text is saved as the brand's own terms."
                    />
                    <TextArea
                      rows={8}
                      value={effectiveTemplateTerms}
                      onChange={(terms) => {
                        setTemplateTermsTouched(true);
                        setTemplateTerms(terms);
                      }}
                      className="min-h-[10rem] resize-y !text-base !text-gray-800 placeholder:text-gray-400 sm:!text-sm dark:!text-white/90"
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="border-t border-gray-200 pt-4 dark:border-gray-600">
                <FieldLabel
                  label="Custom terms"
                  description="Write the complete Terms & Conditions shown for this brand."
                />
                <TextArea
                  rows={8}
                  placeholder="Write the complete Terms & Conditions for this brand…"
                  value={customTerms}
                  onChange={setCustomTerms}
                  className="min-h-[10rem] resize-y !text-base !text-gray-800 placeholder:text-gray-400 sm:!text-sm dark:!text-white/90"
                />
              </div>
            )}
          </section>

          <section
            id="create-brand-section-tracking-period"
            className={`space-y-4 rounded-xl border border-gray-200 bg-gray-50/80 p-4 dark:border-gray-800 dark:bg-white/[0.02] ${SCROLL_CLASS}`}
          >
            <div>
              <h2 className="text-sm font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
                Cashback tracking period
              </h2>
              <p className="mt-1 max-w-3xl text-sm leading-relaxed text-gray-500 dark:text-gray-400">
                The Purchase → Tracking → Confirm steps customers see on this
                brand&apos;s shop page.{" "}
                <span className="font-medium text-gray-700 dark:text-gray-300">
                  Auto
                </span>{" "}
                mirrors the affiliate partner&apos;s validation terms (Tracking)
                and payment terms (Confirm);{" "}
                <span className="font-medium text-gray-700 dark:text-gray-300">
                  Manual
                </span>{" "}
                sets the windows for this brand.
              </p>
            </div>

            {(() => {
              const preview = resolveTrackingPeriodPreview({
                tracking_period_mode: trackingPeriodMode,
                tracking_days: trackingDays,
                confirm_days: confirmDays,
                flow_type: flowType,
                tracking_subtitle: trackingSubtitle,
                confirm_subtitle: confirmSubtitle,
              });
              const sourceLabel =
                preview.source === "manual"
                  ? "Manual — set for this brand"
                  : preview.source === "partner"
                    ? "Auto — from partner validation and payment terms"
                    : "Auto — platform default (no partner terms on file)";
              return (
                <>
                  <dl className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                        Purchase
                      </dt>
                      <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                        with GoGoCash
                      </dd>
                    </div>
                    {preview.flow_type === "two_step" ? (
                      <div>
                        <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                          Tracking and confirm
                        </dt>
                        <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                          {formatTrackingDays(preview.confirm_days)}
                        </dd>
                        <dd className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                          {preview.confirm_subtitle}
                        </dd>
                      </div>
                    ) : (
                      <>
                        <div>
                          <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                            Tracking
                          </dt>
                          <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                            {formatTrackingDays(preview.tracking_days)}
                          </dd>
                          <dd className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                            {preview.tracking_subtitle}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                            Confirm
                          </dt>
                          <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                            {formatTrackingDays(preview.confirm_days)}
                          </dd>
                          <dd className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                            {preview.confirm_subtitle}
                          </dd>
                        </div>
                      </>
                    )}
                  </dl>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {sourceLabel}
                  </p>
                </>
              );
            })()}

            <div className="space-y-4 border-t border-gray-200 pt-4 dark:border-gray-800">
              <div className="flex flex-wrap gap-4">
                <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                  <input
                    type="radio"
                    name="create-brand-tracking-period-mode"
                    className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                    checked={trackingPeriodMode === "auto"}
                    onChange={() => setTrackingPeriodMode("auto")}
                  />
                  Auto — fetch from affiliate partner
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                  <input
                    type="radio"
                    name="create-brand-tracking-period-mode"
                    className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                    checked={trackingPeriodMode === "manual"}
                    onChange={() => setTrackingPeriodMode("manual")}
                  />
                  Manual
                </label>
              </div>
              <Switch
                label="Combined 2-step flow (Tracking and confirm)"
                checked={flowType === "two_step"}
                onChange={(checked) =>
                  setFlowType(checked ? "two_step" : "three_step")
                }
              />
              <TrackingPeriodManualEditor
                trackingMode={trackingPeriodMode}
                confirmMode={trackingPeriodMode}
                flowType={flowType}
                trackingDays={trackingDays}
                confirmDays={confirmDays}
                trackingSubtitle={trackingSubtitle}
                confirmSubtitle={confirmSubtitle}
                onTrackingDaysChange={setTrackingDays}
                onConfirmDaysChange={setConfirmDays}
                onTrackingSubtitleChange={setTrackingSubtitle}
                onConfirmSubtitleChange={setConfirmSubtitle}
              />
            </div>
          </section>

          {/* Logos & media — same structure as FormOffer `offer-section-media` */}
          <section
            id="create-brand-section-media"
            className={`space-y-4 ${SCROLL_CLASS}`}
          >
            <h4 className="text-sm font-semibold tracking-wide text-gray-500 uppercase dark:text-gray-400">
              Logos &amp; media
            </h4>
            <p className="text-xs text-gray-500 dark:text-gray-400">
              Upload a square logo for product/brand cards and a wide banner for
              the brand page hero.
            </p>

            <div>
              <FieldLabel
                label="Brand logo"
                description="Square (1:1), minimum 144 × 144 px — shown on product/brand cards across the app."
              />
              <Input
                id="create-brand-logo"
                type="file"
                name="logo_desktop"
                accept="image/*"
                onChange={(e) => setLogoFile(e.target.files?.[0] ?? null)}
              />
              {logoFile && logoPreview ? (
                <RemoteOrBlobImage
                  src={logoPreview}
                  alt="Brand logo preview"
                  width={256}
                  height={256}
                  className="mt-2 h-32 w-32 rounded-lg border border-gray-200 object-contain dark:border-gray-600"
                />
              ) : null}
            </div>

            <div>
              <FieldLabel
                label="Brand banner"
                description="Wide 1,200 × 410 ratio — shown as the banner on the brand/shop detail page."
              />
              <Input
                id="create-brand-banner"
                type="file"
                name="banner"
                accept="image/*"
                onChange={(e) => setBannerFile(e.target.files?.[0] ?? null)}
              />
              {bannerFile && bannerPreview ? (
                <RemoteOrBlobImage
                  src={bannerPreview}
                  alt="Brand banner preview"
                  width={1200}
                  height={410}
                  className="mt-2 aspect-[1200/410] h-auto w-[320px] max-w-full rounded-lg border border-gray-200 object-cover dark:border-gray-600"
                />
              ) : null}
            </div>
          </section>

          <section
            id="create-brand-section-internal"
            className={`space-y-4 ${SCROLL_CLASS}`}
          >
            <div>
              <label
                htmlFor="create-brand-desc"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Internal description (optional)
              </label>
              <textarea
                id="create-brand-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
              />
            </div>
          </section>
        </fieldset>

        <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
          <label
            htmlFor="create-brand-add-another"
            className="mr-auto flex cursor-pointer items-start gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700 dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-200"
            title="After saving, keep brand-level fields (name, logo, availability) and clear the country/tracking inputs so you can add another country variant of this brand quickly."
          >
            <input
              id="create-brand-add-another"
              type="checkbox"
              checked={addAnotherCountry}
              onChange={(e) => setAddAnotherCountry(e.target.checked)}
              className="text-brand-600 focus:ring-brand-500 mt-0.5 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-gray-900"
            />
            <span>
              <span className="font-medium">
                Save and add another country variant
              </span>
              <span className="block text-xs text-gray-500 dark:text-gray-400">
                Keeps brand fields, clears the country / tracking inputs.
              </span>
            </span>
          </label>
          <Link
            href="/brands"
            className="inline-flex items-center justify-center rounded-full border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-200 dark:hover:bg-gray-700"
          >
            Cancel
          </Link>
          <button
            type="submit"
            disabled={submitting || !formDirty || !canManageBrands}
            className="bg-brand-500 hover:bg-brand-600 dark:bg-brand-600 dark:hover:bg-brand-500 rounded-full px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50"
          >
            {submitting
              ? "Creating…"
              : addAnotherCountry
                ? "Save & add another"
                : "Create brand"}
          </button>
        </div>
      </form>
    </div>
  );
}
