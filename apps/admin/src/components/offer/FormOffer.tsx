"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FetchBestResponse } from "@/components/commission/CommissionManagementClient";
import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import NoData from "@/components/common/NoData";
import CopyButton from "@/components/ui/CopyButton";
import Input from "../form/input/InputField";
import DatePicker from "../form/date-picker";
import TimeFieldHM from "../form/input/TimeFieldHM";
import TextArea from "../form/input/TextArea";
import client, { fetcher } from "@/lib/axios/client";
import { normalizeBrandCategoryTags } from "@/lib/brandCategoryTags";
import { devError } from "@/lib/devConsole";
import { formatDate } from "@/lib/dateFormat";
import toast from "react-hot-toast";
import Button from "../ui/button/Button";
import SecondaryButton from "../ui/button/SecondaryButton";
import PrimaryButton from "../ui/button/PrimaryButton";
import { SUPPORT_BUTTON_CLASS } from "../ui/button/SupportButton";
import ProductTypeTable from "./ProductTypeTable";
import {
  OFFER_MOCK_TERMS,
  memberShownTermsMapFromCategoryList,
  policyTermsMapFromCategoryList,
  resolveConfiguredOfferPolicyTerms,
  resolveOfferGoGoCashCategoryName,
  resolveOfferPolicyBaseTerms,
  templateTermsToStore,
} from "@/lib/offerPolicyTerms";
import {
  CUSTOM_POLICY_CATEGORY_ID,
  inferOfferPolicyMode,
  type OfferPolicyMode,
} from "@/lib/offerPolicyMode";
import { OfferPolicyModeSwitch } from "./OfferPolicyModeSwitch";
import Switch from "../form/switch/Switch";
import { CashbackAllowedChoice } from "./CashbackAllowedChoice";
import { MemberRateCheckNotice } from "./MemberRateCheckNotice";
import { ProgrammeRulesPanel } from "./ProgrammeRulesPanel";
import { CASHBACK_ALLOWED_SWITCH_ON_REASON } from "@/lib/cashbackAllowed";
import {
  Offer,
  OfferRequestForm,
  type OfferCompetitorCaveat,
  type OfferDisplayTags,
  type OfferProductTypeEntry,
} from "@/types/api";
import { pathImage } from "@/utils/helper";
import {
  offerNeedsReviewedMerchantDomains,
  resolveAdminPartnerFeedLogoPath,
  resolveAdminSquareLogoUploadPath,
} from "@/lib/offerDisplay";
import { getOfferAvailabilityDisplay } from "@/lib/offerAvailabilityDisplay";
import { reorder } from "@/lib/reorder";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { useMutation, useQuery } from "@tanstack/react-query";
import { adminV2ProgramCapCurrency } from "@gogocash/contracts";
import type { ResCategoryList } from "@/types/category";
import {
  extractDeeplinkStoreIds,
  mergeDeeplinkStoreOptions,
} from "@/data/deeplinkStores";
import {
  AFFILIATE_NETWORKS,
  affiliateNetworkIdForOfferId,
} from "@/data/affiliateNetworks";
import {
  bestPartnerRawFromCommissions,
  commissionFieldsFromPartnerRaw,
} from "@/lib/autoCommissionFromPartner";
import {
  buildSuggestedAppDeeplink,
  formatPartnerRatesMinMax,
} from "@/lib/offerDeeplink";
import { defaultLookupFromBrandAndCountry } from "@/lib/createBrandLookupSlug";
import { inspectTrackingUrl } from "@/lib/affiliateTrackingHosts";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import {
  applyPlatformFee,
  formatPercentAmount,
  reconcileCommissionOnFeeChange,
  reversePlatformFee,
} from "@/lib/commissionFee";
import {
  cashMemberAmountHint,
  cashMemberAmountLabel,
  netCommissionFromRaw,
} from "@/lib/productTypeCommission";
import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import {
  cashAmountFromText,
  EMPTY_PRODUCT_TYPE_DRAFT,
  highestCashbackPercent,
  productTypeDraftToEntry,
  productTypeEntryToDraft,
} from "@/lib/productTypeDraft";
import { appendCashbackPatchFields } from "@/lib/offerCashbackSave";
import {
  MAX_CAP_OFF_COPY,
  MAX_CAP_REQUIRED_MESSAGE,
  MAX_CAP_USE_DOT_MESSAGE,
  formatUpsizeMaxCap,
  maxCapCurrency,
  maxCapHasComma,
  parseMaxCapAmount,
  takeMaxCapTyped,
} from "@/lib/offerMaxCap";
import {
  SHOPBACK_CAVEAT_LABELS,
  shopbackRateFromList,
  upsertShopbackRate,
} from "@/lib/competitorRates";
import {
  appendUpsizePatchFields,
  type UpsizePatchFields,
} from "@/lib/offerUpsizeSave";
import { isUpsizeEnded } from "@/lib/upsizeStatus";
import {
  localTodayIso,
  upsizeDateBounds,
  withUpsizeStartDate,
} from "@/lib/upsizeSchedule";
import {
  MAX_TRACKING_PERIOD_DAYS,
  MIN_TRACKING_PERIOD_DAYS,
  formatTrackingDays,
  isValidTrackingDayCount,
  resolveManualTrackingPeriodDays,
  resolveTrackingPeriodPreview,
} from "@/lib/offerTrackingPeriod";
import { STATUS_BADGE_BASE } from "@/lib/statusBadge";
import {
  brandSectionSaveBlockedMessage,
  isBrandSectionDirty,
} from "@/lib/brandSectionEdit";
import { isDirty } from "@/lib/isDirty";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";
import { twMerge } from "tailwind-merge";
import { CARD_CLASS } from "@/components/brand/brandPageUi";
import { OfferFullscreenCardShell } from "./OfferFullscreenCardShell";
import { TrackingPeriodManualEditor } from "./TrackingPeriodManualEditor";
import MintabilityBadge from "./MintabilityBadge";
import { FormSectionJumpNav } from "@/components/form/FormSectionJumpNav";

import {
  CONTROL_BASE,
  controlHeight,
  controlPadding,
  controlRole,
  controlText,
} from "@/components/ui/control/controlTokens";

/**
 * The Cancel / Save pair that appears in six section headers of this form.
 * Composed from the control tokens rather than restated inline: the six copies
 * were byte-identical, the save side used `bg-brand-600` (the hover step as a
 * resting fill), and both built their height from `py-1.5`, which the lint gate
 * cannot see. See docs/CONTROL_SYSTEM_CLEANUP_PLAN.md.
 */
const SAVE_ACTION_CLASS = [
  CONTROL_BASE,
  controlHeight("L"),
  controlPadding("L"),
  controlText("L"),
  controlRole("primary"),
].join(" ");

const CANCEL_ACTION_CLASS = [
  CONTROL_BASE,
  controlHeight("L"),
  controlPadding("L"),
  controlText("L"),
  controlRole("secondary"),
].join(" ");

function formatPartnerMaxCap(offer: Offer | null): string {
  const raw = offer?.partner_max_cap;
  if (raw === undefined || raw === null || raw === "") return "—";
  if (typeof raw === "string") return raw.trim() || "—";
  const cur = offer?.currency?.trim();
  const formatted = Number.isFinite(raw) ? raw.toLocaleString() : String(raw);
  return cur ? `${formatted} ${cur}` : formatted;
}

/** Whether an offer form already carries any upsize-event data (drives the
 *  "Launch Upsize Event" default — launched when there's something to show). */
function offerFormHasUpsize(f: OfferRequestForm): boolean {
  return Boolean(
    f.upsize_start_date ||
    f.upsize_end_date ||
    f.upsize_start_time ||
    f.upsize_end_time ||
    f.upsize_special_commission != null ||
    f.upsize_max_cap != null ||
    (f.upsize_product_types ?? []).length > 0,
  );
}

function FieldLabel({
  label,
  description,
}: {
  label: React.ReactNode;
  description: string;
}) {
  return (
    <div className="mb-1.5">
      <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
        {label}
      </p>
      <p className="text-theme-xs text-gray-500 dark:text-gray-400">
        {description}
      </p>
    </div>
  );
}

/**
 * #2849, #4365: the currency a Max cap is counted in, beside its amount box.
 * The payout counts a THB purchase in THB and converts any other to USD when
 * it comes in, so the base and the upsize Max cap share it (`maxCapCurrency`).
 */
function CapCurrencyBox({
  currency,
  testId,
}: {
  currency: string;
  testId: string;
}) {
  return (
    <span
      data-testid={testId}
      className="text-head-sm inline-flex h-11 w-24 items-center rounded-lg border border-gray-300 bg-gray-50 px-3.5 text-gray-600 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-400"
    >
      {currency}
    </span>
  );
}

/** The rule under a Max cap's currency box. */
function CapCurrencyRule() {
  return (
    <p className="text-head-sm-desc mt-1.5 text-gray-600 dark:text-gray-400">
      THB when the shop pays in THB, USD for any other currency.
    </p>
  );
}

/**
 * #5438 (review round 3, L3; round 4, Low 3): a program a partner sync moved
 * while its caps keep the currency they were typed in. A new cap is typed in
 * the program's cap currency now. With the switch off or in dry-run the API
 * takes it in one save; while the guard is `1` both caps must be cleared and
 * saved first, so the line holds in every state.
 */
function capsTypedInAnotherCurrency(saved: string, now: string): string {
  return `The saved caps were typed in ${saved}. Type them again in ${now}; while the currency guard is on, clear both caps and save first.`;
}

/**
 * #3054: the save's refusal of the Shop now page, or null for any other failure.
 * The API client rejects with the response, so the body sits on `data`. The
 * service refuses a page with SHOP_NOW_PAGE_REFUSED. The DTO's own checks, such
 * as the 2048-character cap, answer 400 with no code, and their message names
 * the field, so that message is matched by its field name.
 */
function shopNowUrlFieldError(err: unknown): string | null {
  const response = err as {
    status?: unknown;
    data?: { code?: unknown };
  } | null;
  if (response?.data?.code === "SHOP_NOW_PAGE_REFUSED") {
    return getApiErrorMessage(err);
  }
  if (response?.status !== 400) return null;
  const message = getApiErrorMessage(err, "");
  return /\bshop_now_url\b/.test(message) ? message : null;
}

const OFFER_FORM_SECTION_SCROLL_CLASS = "scroll-mt-24";

/**
 * On a brand page the sections stand on the page as its cards, like the rest
 * of the brand page: plain sections take the card surface, tinted ones keep
 * their colour and take only the card shape.
 */
function sectionSurface(
  framed: string,
  pageLayout: boolean,
  tint: "plain" | "tinted" = "plain",
): string {
  if (!pageLayout) return framed;
  return twMerge(
    framed,
    tint === "plain" ? CARD_CLASS : "rounded-2xl p-5 sm:p-6",
  );
}

/**
 * Commission entry-mode toggle (Manual / Auto) — compact "Support button" look
 * (h-7, text-xs). Inactive wears SUPPORT_BUTTON_CLASS; the selected mode is
 * brand-filled so the active choice stays obvious.
 */
const COMMISSION_MODE_TOGGLE_ACTIVE =
  "inline-flex h-7 items-center justify-center rounded-lg border border-brand-500 bg-brand-500 px-3 text-xs font-medium text-white transition hover:bg-brand-600 disabled:cursor-not-allowed disabled:bg-brand-300";
const COMMISSION_MODE_TOGGLE_INACTIVE = `${SUPPORT_BUTTON_CLASS} transition disabled:cursor-not-allowed disabled:opacity-50`;

/** Plain-text rendering of a saved field value (Cashback view mode). */
const CASHBACK_READONLY_VALUE =
  "flex min-h-11 items-center text-sm font-medium text-gray-800 dark:text-gray-200";

/** Plain-text rendering of the upsize promo window (view mode). */
function formatUpsizePeriod(
  startDate: string | null | undefined,
  startTime: string | null | undefined,
  endDate: string | null | undefined,
  endTime: string | null | undefined,
): string {
  const start = startDate
    ? `${formatDate(startDate)}${startTime ? ` ${startTime}` : ""}`
    : "";
  const end = endDate
    ? `${formatDate(endDate)}${endTime ? ` ${endTime}` : ""}`
    : "";
  if (!start && !end) return "—";
  return `${start || "—"} to ${end || "—"}`;
}

/** Blank upsize per-product-line draft. Description rewrite starts off (#467). */
const EMPTY_UPSIZE_DRAFT: OfferProductTypeEntry = {
  name: "",
  commission_info: "",
  deeplink: "",
  description_rewrite: false,
  description: "",
};

/**
 * The upsize line editor's draft: the saved row plus the cash amount as typed
 * (#3129). `amount` is a number, so a box fed from it loses the "." of "6." on
 * the next keystroke and 6.37 becomes 637. `amount_text` is editing-only:
 * addUpsizeDraft drops it, and serializeOfferProductTypes never sends it.
 */
type UpsizeLineDraft = OfferProductTypeEntry & { amount_text?: string };

/** Blue (brand-filled) Support button — for the product-type "Add" action. */
const SUPPORT_BUTTON_BLUE_CLASS = COMMISSION_MODE_TOGGLE_ACTIVE;
/** Default (outline) Support button with disabled states — for "Cancel". */
const SUPPORT_BUTTON_DEFAULT_CLASS = `${SUPPORT_BUTTON_CLASS} disabled:cursor-not-allowed disabled:opacity-50`;

type IdLabelOption = { id: string; label: string };

function OfferFormSectionNav({
  showReference,
  showMedia,
}: {
  showReference: boolean;
  showMedia: boolean;
}) {
  const links = useMemo(
    () =>
      [
        ...(showReference
          ? [{ id: "offer-section-reference", label: "Reference" }]
          : []),
        { id: "offer-section-brand", label: "Brand & Cashback" },
        { id: "offer-section-merch", label: "Promotion" },
        { id: "offer-section-upsize", label: "Upsize event" },
        ...(showMedia
          ? [{ id: "offer-section-media", label: "Logo & Medias" }]
          : []),
        { id: "offer-section-tracking", label: "Partner & Tracking link" },
        {
          id: "offer-section-tracking-period",
          label: "Cashback tracking period",
        },
        { id: "offer-section-policy", label: "Terms & Conditions" },
      ] as const,
    [showReference, showMedia],
  );
  return (
    <FormSectionJumpNav links={[...links]} ariaLabel="Jump to form section" />
  );
}

/** Preview pills for the “Offer tags” block (kept pure for clarity and reuse). */
function buildOfferTagPreviewChips(
  tags: OfferDisplayTags,
  offer: Offer | null,
): string[] {
  const chips: string[] = [];
  if (tags.brand_category_enabled) {
    chips.push(
      tags.brand_category_label.trim() ||
        (offer?.categories?.trim() ? offer.categories : "Brand category"),
    );
  }
  if (tags.extra_cashback_tag) chips.push("Extra cashback");
  if (tags.grab_coupon_tag) chips.push("Grab Coupon");
  if (tags.expire_in_days_enabled && tags.expire_in_days != null) {
    chips.push(`Expire in ${tags.expire_in_days} days`);
  }
  return chips;
}

function FormOfferBrandReferenceStrip({
  offer,
  form,
  pageLayout,
}: {
  offer: Offer;
  form: OfferRequestForm;
  pageLayout: boolean;
}) {
  const persistedLogo = resolveAdminPartnerFeedLogoPath(offer);
  const logoDesktopObjectUrl = useObjectUrl(form.logo_desktop);
  const logoMobileObjectUrl = useObjectUrl(form.logo_mobile);
  const logoSrc =
    logoDesktopObjectUrl ??
    logoMobileObjectUrl ??
    pathImage(persistedLogo || null);
  const availability = getOfferAvailabilityDisplay(offer);
  const availabilityValue = availability.clarification
    ? `${availability.availabilityLabel} — ${availability.clarification}`
    : availability.availabilityLabel;

  const meta = [
    { label: "Offer ID", value: offer._id },
    { label: "Lookup slug", value: offer.lookup_value?.trim() || "—" },
    { label: "Category", value: offer.categories?.trim() || "—" },
    { label: "Partner offer name", value: offer.offer_name?.trim() || "—" },
    { label: "Availability", value: availabilityValue },
    {
      label: "Configured country / variant",
      value: availability.configuredCountry,
    },
    {
      label: "Default / fallback country",
      value: availability.fallbackCountry,
    },
  ] as const;

  return (
    <section
      id="offer-section-reference"
      className={sectionSurface(
        `border-brand-200/80 bg-brand-50/40 dark:border-brand-500/30 dark:bg-brand-500/5 rounded-xl border p-4 sm:p-5 ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
        pageLayout,
        "tinted",
      )}
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div>
          <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
            Brand reference
          </h4>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-gray-500 dark:text-gray-400">
            Partner feed snapshot: logo and IDs so you know which merchant row
            you are editing. Nothing here is saved from this form.
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-start sm:gap-6">
        <div className="flex shrink-0 flex-col gap-1.5">
          <span className="text-xs font-medium text-gray-600 dark:text-gray-400">
            Logo
          </span>
          <div className="shadow-theme-xs flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border border-gray-200 bg-white sm:h-[5.5rem] sm:w-[5.5rem] dark:border-gray-600 dark:bg-gray-900">
            {logoSrc.trim() ? (
              <RemoteOrBlobImage
                src={logoSrc}
                alt="Brand logo"
                width={128}
                height={128}
                className="h-full w-full object-contain"
              />
            ) : (
              <span className="px-1 text-center text-[10px] leading-tight text-gray-400 dark:text-gray-500">
                No image
              </span>
            )}
          </div>
        </div>
        <dl className="grid min-w-0 flex-1 grid-cols-1 gap-x-8 gap-y-4 text-xs sm:grid-cols-2">
          {meta.map(({ label, value }) => {
            const copyable =
              value !== "—" &&
              (label === "Offer ID" ||
                label === "Lookup slug" ||
                label === "Partner offer name" ||
                label === "Category");
            return (
              <div
                key={label}
                className="min-w-0 rounded-lg border border-gray-200/80 bg-white/60 px-3 py-2.5 dark:border-gray-600/60 dark:bg-white/[0.03]"
              >
                <dt className="text-[11px] font-medium text-gray-500 dark:text-gray-400">
                  {label}
                </dt>
                <dd className="mt-1 flex items-start justify-between gap-2 font-mono text-[13px] font-medium break-all text-gray-900 dark:text-gray-100">
                  <span className="min-w-0">{value}</span>
                  {copyable ? (
                    <span className="shrink-0 pt-0.5">
                      <CopyButton value={String(value)} />
                    </span>
                  ) : null}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </section>
  );
}

interface FormOfferProps {
  fetchOffers: () => void;
  openModal: boolean | Offer;
  setOpenModal: React.Dispatch<React.SetStateAction<boolean | Offer>>;
  form: OfferRequestForm;
  setForm: React.Dispatch<React.SetStateAction<OfferRequestForm>>;
  isLoading: boolean;
  setIsLoading: React.Dispatch<React.SetStateAction<boolean>>;
  /**
   * Set when this programme is grouped under a brand. Name, brand category,
   * tags, Top Brands and Platform brand are then edited once on that brand
   * page, so this section keeps only the Live switch and the lookup slug.
   */
  brandContext?: { brandName: string; country: string; href: string };
  /**
   * The form is the page itself (a brand's own page): no Edit offer frame,
   * and each section is a card on the page.
   */
  pageLayout?: boolean;
  /**
   * Whether this admin may change the offer. Every section saves through
   * `PATCH /admin/update-offer/:id`, which the API allows for superadmin only
   * (#2890 role check), so callers pass `isSuperadminApiRole(apiRole)`. When
   * false no section offers Edit, and one line says who can. Defaults to true;
   * the API refuses the save either way.
   */
  canEdit?: boolean;
  /**
   * #6498: whether this admin may set up the upsize. The Upsize event saves
   * through `PATCH /admin/offer/:id/upsize`, which any admin who manages
   * brands may call, so callers pass `can("brands:manage")`. Defaults to
   * `canEdit`.
   */
  canEditUpsize?: boolean;
}
const FormOffer = ({
  fetchOffers,
  openModal,
  setOpenModal,
  form,
  setForm,
  isLoading,
  brandContext,
  pageLayout = false,
  canEdit = true,
  canEditUpsize = canEdit,
}: FormOfferProps) => {
  const inBrand = Boolean(brandContext);
  // Platform fee % from Fee Structure (falls back to 30 while loading / on error).
  const { feePercent, isFallback: feeIsFallback } = useSystemFeePercent();
  const logoDesktopUrl = useObjectUrl(form.logo_desktop);
  const bannerUrl = useObjectUrl(form.banner);
  const offer = openModal && typeof openModal === "object" ? openModal : null;
  const persistedBannerPath =
    offer?.banner ?? offer?.banner_mobile ?? offer?.logo_circle ?? "";
  const offerCountry = offer?.countries ?? "";
  // Lookup slug: when synced, the slug is derived from the offer name + country
  // (brandname_countrycode) and the input is read-only; off by default so an
  // existing offer's saved slug is preserved and freely editable.
  const [syncLookupFromBrandCountry, setSyncLookupFromBrandCountry] =
    useState(false);
  useEffect(() => {
    if (!syncLookupFromBrandCountry) return;
    setForm((prev) => ({
      ...prev,
      lookup_value: defaultLookupFromBrandAndCountry(
        prev.offer_name_display,
        offerCountry,
      ),
    }));
  }, [
    syncLookupFromBrandCountry,
    form.offer_name_display,
    offerCountry,
    setForm,
  ]);
  const networkId = offer
    ? form.affiliate_network_id.trim() ||
      affiliateNetworkIdForOfferId(offer._id)
    : "";

  const { data: brandsRes } = useQuery({
    queryKey: [...COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY, networkId],
    queryFn: async () => {
      const { data } = await client.get<{
        data: { id: string; appDeeplink: string }[];
      }>("/admin/commission-management/brands", { params: { networkId } });
      return data;
    },
    enabled: Boolean(offer && networkId),
    staleTime: 30_000,
  });

  const brandRowForOffer = useMemo(() => {
    if (!offer) return null;
    return brandsRes?.data?.find((b) => b.id === offer._id) ?? null;
  }, [brandsRes?.data, offer]);

  // When per-row product types are in play ("All product types" off), the single
  // offer commission isn't hand-entered — it tracks the highest per-row cashback
  // %. It is derived here rather than written into `form` while rendering: `form`
  // is the parent's state, so a render-time write can never settle inside this
  // component and React gives up with #301 (#2884). A cashback Save persists it.
  const highestRowCashback = useMemo(
    () => highestCashbackPercent(form.product_types ?? []),
    [form.product_types],
  );
  // The single-commission controls are read-only when per-row rates drive the
  // value ("All product types" off) — it's auto-filled from the highest line.
  const commissionLockedToRows = !form.all_product_types;
  const rowCommissionStore = commissionLockedToRows ? highestRowCashback : null;
  /** The net offer commission shown and saved: the highest row when rows drive it. */
  const commissionStore = rowCommissionStore ?? form.commission_store;

  const partnerPreviewDeeplink = useMemo(() => {
    if (!offer) return "";
    const nw =
      form.affiliate_network_id.trim() ||
      affiliateNetworkIdForOfferId(offer._id);
    return buildSuggestedAppDeeplink(
      offer,
      nw,
      commissionStore,
      form.deeplink_store_id,
    );
  }, [
    offer,
    form.affiliate_network_id,
    commissionStore,
    form.deeplink_store_id,
  ]);

  const affiliateSelectOptions = useMemo<IdLabelOption[]>(
    () => AFFILIATE_NETWORKS.map((n) => ({ id: n.id, label: n.name })),
    [],
  );
  /**
   * The picker used to be the hardcoded DEEPLINK_STORE_OPTIONS snapshot, so any
   * advertiser added on the network was unselectable — and `resolveDeeplinkStoreId`
   * then keyword-guessed, silently landing on `global`. Derive the live set from
   * the `store=` param of our own brand deeplinks (already fetched via
   * `brandsRes`), and always include the offer's saved value.
   */
  const advertiserSelectOptions = useMemo<IdLabelOption[]>(
    () =>
      mergeDeeplinkStoreOptions({
        currentId: form.deeplink_store_id,
        derivedIds: extractDeeplinkStoreIds(
          (brandsRes?.data ?? []).map((b) => b.appDeeplink),
        ),
      }),
    [brandsRes?.data, form.deeplink_store_id],
  );

  /** Names from Brand Info → Product Type rows, for Upsize line picker.
   *  Excludes tagline (group-heading) rows — those aren't selectable product types. */
  const upsizeProductTypeNameOptions = useMemo(() => {
    const names = (form.product_types ?? [])
      .filter((r) => !r.is_tagline)
      .map((r) => r.name.trim())
      .filter(Boolean);
    return [...new Set(names)];
  }, [form.product_types]);

  /** When there are no product-type rows, the app tracking link is stored via commission API (same as Commission Management). */
  const serverSuggestedDeeplink = useMemo(() => {
    if (!offer) return null;
    const saved = brandRowForOffer?.appDeeplink?.trim() ?? "";
    if (!saved || saved === partnerPreviewDeeplink) return null;
    return saved;
  }, [offer, brandRowForOffer?.appDeeplink, partnerPreviewDeeplink]);

  /** Scoped to `offer._id` so switching offers does not reuse a stale typed URL (no reset effect). */
  const [deeplinkOverride, setDeeplinkOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);

  const offerDeeplinkDraft = useMemo(() => {
    if (deeplinkOverride && offer && deeplinkOverride.offerId === offer._id) {
      return deeplinkOverride.value;
    }
    return serverSuggestedDeeplink ?? partnerPreviewDeeplink;
  }, [
    deeplinkOverride,
    offer,
    serverSuggestedDeeplink,
    partnerPreviewDeeplink,
  ]);

  /**
   * Edit-mode raw partner tracking URL (#518). Seeded from `offer.tracking_link`
   * (the raw affiliate URL, exposed separately from the generated app deeplink,
   * `types/api.ts`). Scoped to `offer._id` so switching offers never reuses a
   * stale typed URL. The GoGoCash app link stays auto-generated server-side
   * (#517 parity) — this is the single source the admin edits.
   */
  const [affiliateUrlOverride, setAffiliateUrlOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);

  const affiliateUrlDraft = useMemo(() => {
    if (
      affiliateUrlOverride &&
      offer &&
      affiliateUrlOverride.offerId === offer._id
    ) {
      return affiliateUrlOverride.value;
    }
    return offer?.tracking_link ?? "";
  }, [affiliateUrlOverride, offer]);

  // #1331 — classify the pasted tracking URL for inline feedback: is it a valid
  // https link, and which affiliate partner's host is it? Lets an admin paste a
  // deeplink from any network and immediately see it is valid and which partner
  // it maps to, then one-click align the partner select when they differ.
  const trackingUrlInfo = useMemo(
    () => inspectTrackingUrl(affiliateUrlDraft),
    [affiliateUrlDraft],
  );

  const [merchantDomainsOverride, setMerchantDomainsOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);
  const merchantDomainsDraft =
    merchantDomainsOverride &&
    offer &&
    merchantDomainsOverride.offerId === offer._id
      ? merchantDomainsOverride.value
      : (offer?.merchant_domains ?? []).join(", ");

  // #3054: the same offerId-scoped shape as the merchant domains above. The
  // override is set only by an unsaved edit, so it doubles as the "edited since
  // the last save" flag: a successful save clears it. `shopNowUrlSaved` keeps the
  // page a save returned on show until the parent refetches.
  const [shopNowUrlOverride, setShopNowUrlOverride] = useState<{
    offerId: string;
    value: string;
  } | null>(null);
  const [shopNowUrlSaved, setShopNowUrlSaved] = useState<{
    offerId: string;
    value: string;
  } | null>(null);
  const savedShopNowUrl =
    shopNowUrlSaved && offer && shopNowUrlSaved.offerId === offer._id
      ? shopNowUrlSaved.value
      : (offer?.shop_now_url ?? "");
  const shopNowUrlDraft =
    shopNowUrlOverride && offer && shopNowUrlOverride.offerId === offer._id
      ? shopNowUrlOverride.value
      : savedShopNowUrl;
  // The edited-since-the-last-save flag for this offer: the only state a save
  // sends the page from.
  const shopNowUrlEdited = Boolean(
    shopNowUrlOverride && offer && shopNowUrlOverride.offerId === offer._id,
  );
  // #3054: checkShopNowUrl refuses every page on a manual programme.
  // A row with no `source` is Involve, so only "manual" is left out. A page that
  // is already saved stays on show, so it can still be cleared.
  const shopNowApplies =
    offer?.source !== "manual" || savedShopNowUrl.trim() !== "";
  // Where the Shop now field sits, so a refused save can move focus to it.
  const shopNowFieldRef = useRef<HTMLDivElement | null>(null);

  /**
   * Baseline snapshot of the loaded `form`, captured once per offer id (the
   * parent populates `form` before opening the modal, so the first render for a
   * given id already holds the loaded values). Drives "disable Save until the
   * form has unsaved changes". Re-snapshotting only when `form.id` changes uses
   * React's supported "adjust state during render" pattern.
   */
  const [formBaseline, setFormBaseline] = useState<{
    id: string;
    snapshot: OfferRequestForm;
  }>({ id: form.id, snapshot: form });
  if (formBaseline.id !== form.id) {
    setFormBaseline({ id: form.id, snapshot: form });
  }

  /**
   * Auto fee mode: the raw partner number the admin types. The saved
   * commission (`commission_store`) is this minus the platform fee
   * (raw × (1 − fee/100), Fee Structure rate). Held as a string for clean
   * typing; re-derived from the saved net whenever a different offer loads
   * (same `form.id` cadence as the baseline above).
   */
  const [commissionRaw, setCommissionRaw] = useState(() =>
    form.commission_store != null
      ? formatPercentAmount(
          reversePlatformFee(form.commission_store, feePercent),
        )
      : "",
  );
  const [commissionManualText, setCommissionManualText] = useState(() =>
    form.commission_store != null
      ? formatPercentAmount(form.commission_store)
      : "",
  );
  // Upsize "Special commission" mirrors the main commission entry: Auto applies
  // the platform fee to a raw partner %, Manual takes the net directly. Mode +
  // raw are local (the net lives in form.upsize_special_commission).
  const [upsizeCommissionMode, setUpsizeCommissionMode] = useState<
    "auto" | "manual"
  >("auto");
  const [upsizeCommissionRaw, setUpsizeCommissionRaw] = useState(() =>
    form.upsize_special_commission != null
      ? String(reversePlatformFee(form.upsize_special_commission, feePercent))
      : "",
  );
  // "Launch Upsize Event" master toggle — when off the whole upsize config is
  // hidden; launched by default if the offer already carries upsize data.
  const [upsizeLaunched, setUpsizeLaunched] = useState(() =>
    offerFormHasUpsize(form),
  );
  const [commissionRawEdited, setCommissionRawEdited] = useState(false);
  const [upsizeCommissionRawEdited, setUpsizeCommissionRawEdited] =
    useState(false);
  const [commissionRawId, setCommissionRawId] = useState(form.id);
  if (commissionRawId !== form.id) {
    setCommissionRawId(form.id);
    setUpsizeLaunched(offerFormHasUpsize(form));
    setCommissionRaw(
      form.commission_store != null
        ? formatPercentAmount(
            reversePlatformFee(form.commission_store, feePercent),
          )
        : "",
    );
    setCommissionManualText(
      form.commission_store != null
        ? formatPercentAmount(form.commission_store)
        : "",
    );
    setUpsizeCommissionRaw(
      form.upsize_special_commission != null
        ? String(reversePlatformFee(form.upsize_special_commission, feePercent))
        : "",
    );
    setUpsizeCommissionMode("auto");
    setCommissionRawEdited(false);
    setUpsizeCommissionRawEdited(false);
  }
  // The Fee Structure rate resolves asynchronously. When it changes (the 30%
  // fallback giving way to the configured value), reconcile raw ↔ net: a raw
  // the admin authored this session (typed / partner-synced) is ground truth
  // and the stored net is recomputed with the real fee; a raw that was only
  // seeded from the stored net is re-derived so a passive open never rewrites
  // stored economics.
  const [seededFeePercent, setSeededFeePercent] = useState(feePercent);
  if (seededFeePercent !== feePercent) {
    setSeededFeePercent(feePercent);
    const main = reconcileCommissionOnFeeChange({
      rawEdited: commissionRawEdited,
      raw: commissionRaw,
      storedNet: form.commission_store,
      feePercent,
    });
    const upsize = reconcileCommissionOnFeeChange({
      rawEdited: upsizeCommissionRawEdited,
      raw: upsizeCommissionRaw,
      storedNet: form.upsize_special_commission,
      feePercent,
    });
    setCommissionRaw(main.raw);
    setUpsizeCommissionRaw(upsize.raw);
    if (
      main.storedNet !== (form.commission_store ?? null) ||
      upsize.storedNet !== (form.upsize_special_commission ?? null)
    ) {
      setForm((prev) => ({
        ...prev,
        commission_store: main.storedNet,
        upsize_special_commission: upsize.storedNet,
      }));
    }
  }
  // What the Raw % and Manual boxes show: the highest row's figures while rows
  // drive the commission, otherwise the text the admin typed.
  const commissionRawShown =
    rowCommissionStore != null
      ? formatPercentAmount(reversePlatformFee(rowCommissionStore, feePercent))
      : commissionRaw;
  const commissionManualShown =
    rowCommissionStore != null
      ? formatPercentAmount(rowCommissionStore)
      : commissionManualText;

  const applyPartnerCommissionToForm = useCallback(
    (rawPercent: number): boolean => {
      const fields = commissionFieldsFromPartnerRaw(rawPercent, feePercent);
      if (!fields) return false;
      setCommissionRawEdited(true);
      setCommissionRaw(fields.commissionRaw);
      setForm((prev) => ({
        ...prev,
        commission_entry_mode: "auto",
        commission_store: fields.commission_store,
      }));
      return true;
    },
    [setForm, feePercent],
  );

  const fetchBestCommission = useMutation({
    mutationFn: async (payload: {
      offerId: string;
      affiliateNetworkId: string;
    }) => {
      const { data } = await client.post<FetchBestResponse>(
        "/admin/commission-management/fetch-best",
        payload,
      );
      return data;
    },
  });

  const syncAutoCommissionFromPartner = useCallback(async () => {
    if (!offer || commissionLockedToRows) return;

    // #5491 review: read with the program's network, as Get best rate reads
    // it: an AccessTrade or Impact value without % (a fixed amount) is no
    // percent.
    const localRaw = bestPartnerRawFromCommissions(
      offer.commissions ?? [],
      offer.source,
    );
    const affiliateNetworkId =
      form.affiliate_network_id.trim() ||
      affiliateNetworkIdForOfferId(offer._id);

    if (!form.id) {
      if (localRaw > 0) applyPartnerCommissionToForm(localRaw);
      return;
    }

    try {
      const data = await fetchBestCommission.mutateAsync({
        offerId: form.id,
        affiliateNetworkId,
      });
      if (data.bestRatePercent > 0) {
        applyPartnerCommissionToForm(data.bestRatePercent);
        fetchOffers();
        toast.success(
          `Loaded partner rate ${data.bestRatePercent}% (user-facing ${applyPlatformFee(data.bestRatePercent, feePercent)}% after ${feePercent}% fee)`,
        );
        return;
      }
      if (localRaw > 0) {
        applyPartnerCommissionToForm(localRaw);
        // NOT a success: nothing came back from the partner for this merchant,
        // so this is the brand's own stored rate being re-displayed. Framing it
        // as a successful fetch is what let a real cross-merchant defect in the
        // Involve lookup hide behind a green toast and a plausible number.
        toast(
          `Showing the rate on file ${localRaw}% (user-facing ${applyPlatformFee(localRaw, feePercent)}%) — the partner returned no rate for this merchant`,
          { icon: "⚠️" },
        );
        return;
      }
      toast.error(
        "No partner rate found. Set commission in Commission Management or switch to Manual.",
      );
    } catch (err) {
      if (localRaw > 0) {
        applyPartnerCommissionToForm(localRaw);
        // Also not a success — the live lookup failed outright.
        toast(
          `Showing the rate on file ${localRaw}% — live partner sync unavailable, this is not a fresh partner rate`,
          { icon: "⚠️" },
        );
        return;
      }
      toast.error(
        getApiErrorMessage(
          err,
          "Could not fetch partner rate. Try again or enter manually.",
        ),
      );
    }
  }, [
    offer,
    commissionLockedToRows,
    form.id,
    form.affiliate_network_id,
    fetchBestCommission,
    applyPartnerCommissionToForm,
    fetchOffers,
    feePercent,
  ]);

  // Product-type "add" frame: a local draft, committed into form.product_types
  // on Add (the committed lines show in a summary table — a later step). Cancel
  // clears the draft.
  const [productTypeDraft, setProductTypeDraft] = useState(
    EMPTY_PRODUCT_TYPE_DRAFT,
  );
  // Draft frame mode: add a product type, or a tagline (group heading) row.
  const [insertMode, setInsertMode] = useState<"product" | "tagline">(
    "product",
  );
  // The added-product-type table (drag reorder + Action menu) lives in
  // <ProductTypeTable>, which owns its own drag/menu state.
  // Which committed row is loaded into the draft frame for editing (null = adding new).
  const [editingProductIndex, setEditingProductIndex] = useState<number | null>(
    null,
  );

  // Policy section: read-only by default with its own Edit → Cancel/Save
  // (mirrors the User page's "Edit user"). Saves ONLY policy_category_id +
  // custom_terms via a partial PATCH, independent of the form-wide save.
  const [editingPolicy, setEditingPolicy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [policySnapshot, setPolicySnapshot] = useState<{
    policy_category_id: string;
    custom_terms: string;
    note_to_user: string;
  } | null>(null);
  const [policySaveError, setPolicySaveError] = useState<string | null>(null);
  const [templatePolicyCategoryId, setTemplatePolicyCategoryId] = useState("");
  const [templateTermsDraft, setTemplateTermsDraft] = useState("");
  const [templateTermsTouched, setTemplateTermsTouched] = useState(false);
  const [customWritingDraft, setCustomWritingDraft] = useState("");
  // "Add note to users" toggle inside the policy section (note_to_user field).
  const [showNoteToUser, setShowNoteToUser] = useState(() =>
    Boolean(form.note_to_user?.trim()),
  );

  // #724/#734: automatic policy follows the GoGoCash brand category (manual
  // override) first, then the partner feed — so a brand whose GoGoCash category
  // differs from its partner category (TikTok: Marketplace → Shopping Platform)
  // gets the Shopping Platform policy, not the partner Marketplace string.
  const gogocashPolicyCategoryName = resolveOfferGoGoCashCategoryName(
    form.offer_display_tags.brand_category_label,
    offer?.categories,
  );

  const beginEditPolicy = () => {
    const mode = inferOfferPolicyMode(form.policy_category_id);
    const savedTerms = form.custom_terms ?? "";
    const nextTemplateCategoryId =
      mode === "template" ? (form.policy_category_id ?? "") : "";
    const configuredTerms = resolveConfiguredOfferPolicyTerms(
      nextTemplateCategoryId,
      gogocashPolicyCategoryName,
      policyCategories,
      policiesList,
    );
    setPolicySnapshot({
      policy_category_id: form.policy_category_id ?? "",
      custom_terms: savedTerms,
      note_to_user: form.note_to_user ?? "",
    });
    setTemplatePolicyCategoryId(nextTemplateCategoryId);
    setTemplateTermsTouched(false);
    setTemplateTermsDraft(
      mode === "template" ? savedTerms || configuredTerms : configuredTerms,
    );
    setCustomWritingDraft(mode === "custom" ? savedTerms : "");
    setPolicySaveError(null);
    setShowNoteToUser(Boolean(form.note_to_user?.trim()));
    if (mode === "template" && !savedTerms.trim() && configuredTerms) {
      setForm((prev) => ({
        ...prev,
        custom_terms: configuredTerms,
      }));
    }
    setEditingPolicy(true);
  };

  const changePolicyMode = (nextMode: OfferPolicyMode) => {
    const currentMode = inferOfferPolicyMode(form.policy_category_id);
    if (nextMode === currentMode) return;

    if (nextMode === "custom") {
      setTemplatePolicyCategoryId(form.policy_category_id ?? "");
      setTemplateTermsDraft(form.custom_terms ?? "");
      setForm((prev) => ({
        ...prev,
        policy_category_id: CUSTOM_POLICY_CATEGORY_ID,
        custom_terms: customWritingDraft,
      }));
      return;
    }

    setCustomWritingDraft(form.custom_terms ?? "");
    const configuredTerms = resolveConfiguredOfferPolicyTerms(
      templatePolicyCategoryId,
      gogocashPolicyCategoryName,
      policyCategories,
      policiesList,
    );
    setForm((prev) => ({
      ...prev,
      policy_category_id: templatePolicyCategoryId,
      custom_terms: templateTermsDraft || configuredTerms,
    }));
  };

  const changeTemplatePolicyCategory = (categoryId: string) => {
    const configuredTerms = resolveConfiguredOfferPolicyTerms(
      categoryId,
      gogocashPolicyCategoryName,
      policyCategories,
      policiesList,
    );
    setTemplatePolicyCategoryId(categoryId);
    setTemplateTermsTouched(false);
    setTemplateTermsDraft(configuredTerms);
    setForm((prev) => ({
      ...prev,
      policy_category_id: categoryId,
      custom_terms: configuredTerms,
    }));
  };

  const changeActivePolicyTerms = (terms: string) => {
    if (inferOfferPolicyMode(form.policy_category_id) === "custom") {
      setCustomWritingDraft(terms);
    } else {
      setTemplateTermsTouched(true);
      setTemplateTermsDraft(terms);
    }
    setForm((prev) => ({ ...prev, custom_terms: terms }));
  };

  const cancelEditPolicy = () => {
    if (policySnapshot) {
      setForm((prev) => ({
        ...prev,
        policy_category_id: policySnapshot.policy_category_id,
        custom_terms: policySnapshot.custom_terms,
        note_to_user: policySnapshot.note_to_user,
      }));
      setShowNoteToUser(Boolean(policySnapshot.note_to_user.trim()));
    }
    setPolicySaveError(null);
    setEditingPolicy(false);
  };

  const savePolicyEdit = async () => {
    if (!form.id) return;
    // #4968 (founder decision, 1 Nov 2026): a template brand follows its
    // category instead of storing a copy, and no save may change the terms
    // members read (H1). A brand with no text of its own, saved untouched on
    // the same category, keeps following it. Any other text is stored unless
    // it is exactly what the member app shows for the category.
    const untouchedFollowing =
      policySnapshot !== null &&
      !templateTermsTouched &&
      !policySnapshot.custom_terms.trim() &&
      (form.policy_category_id ?? "") === policySnapshot.policy_category_id;
    const templateTermsToSave = untouchedFollowing
      ? ""
      : templateTermsToStore(effectiveTemplateTerms, memberShownTemplateTerms);
    const policyTermsToSave =
      inferOfferPolicyMode(form.policy_category_id) === "template"
        ? templateTermsToSave
        : (form.custom_terms ?? "");
    setSavingPolicy(true);
    setPolicySaveError(null);
    try {
      const fd = new FormData();
      fd.append("policy_category_id", form.policy_category_id ?? "");
      fd.append("custom_terms", policyTermsToSave);
      fd.append("note_to_user", form.note_to_user ?? "");
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      // Re-baseline the saved fields so the form-wide "Save changes" doesn't
      // re-flag this now-persisted policy as dirty.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          policy_category_id: form.policy_category_id ?? "",
          custom_terms: policyTermsToSave,
          note_to_user: form.note_to_user ?? "",
        },
      }));
      setForm((prev) => ({ ...prev, custom_terms: policyTermsToSave }));
      setEditingPolicy(false);
      fetchOffers();
      toast.success("Policy updated successfully");
    } catch (err) {
      devError("Failed to update policy:", err);
      setPolicySaveError(
        getApiErrorMessage(
          err,
          "Could not update policy. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setSavingPolicy(false);
    }
  };

  // Cashback tracking period: the "Purchase → Tracking → Confirm" steps
  // customers see. Auto mirrors partner validation terms (Tracking) and payment
  // terms (Confirm); Manual is per-brand.
  const [editingTrackingPeriod, setEditingTrackingPeriod] = useState(false);
  const [savingTrackingPeriod, setSavingTrackingPeriod] = useState(false);
  const [trackingPeriodSnapshot, setTrackingPeriodSnapshot] = useState<{
    tracking_period_mode: "auto" | "manual";
    tracking_mode: "auto" | "manual";
    confirm_mode: "auto" | "manual";
    tracking_days: number | null;
    confirm_days: number | null;
    flow_type: "three_step" | "two_step";
    tracking_subtitle: string | null;
    confirm_subtitle: string | null;
  } | null>(null);
  const [trackingPeriodSaveError, setTrackingPeriodSaveError] = useState<
    string | null
  >(null);

  const beginEditTrackingPeriod = () => {
    setTrackingPeriodSnapshot({
      tracking_period_mode: form.tracking_period_mode,
      tracking_mode: form.tracking_mode,
      confirm_mode: form.confirm_mode,
      tracking_days: form.tracking_days,
      confirm_days: form.confirm_days,
      flow_type: form.flow_type,
      tracking_subtitle: form.tracking_subtitle,
      confirm_subtitle: form.confirm_subtitle,
    });
    setTrackingPeriodSaveError(null);
    setEditingTrackingPeriod(true);
  };

  const cancelEditTrackingPeriod = () => {
    if (trackingPeriodSnapshot) {
      setForm((prev) => ({ ...prev, ...trackingPeriodSnapshot }));
    }
    setTrackingPeriodSaveError(null);
    setEditingTrackingPeriod(false);
  };

  const saveTrackingPeriodEdit = async () => {
    if (!form.id) return;
    // In two-step flow the single visible window IS confirm, so tracking follows
    // it — otherwise an admin could pin a hidden window they cannot see.
    const combined = form.flow_type === "two_step";
    const trackingManual = combined
      ? form.confirm_mode === "manual"
      : form.tracking_mode === "manual";
    const confirmManual = form.confirm_mode === "manual";

    // Each pinned window is validated on its OWN value. Requiring both (the old
    // shared-switch behaviour) would reject a save that pins only one.
    const needs: string[] = [];
    if (trackingManual && !isValidTrackingDayCount(form.tracking_days)) {
      needs.push(combined ? "the combined window" : "the tracking window");
    }
    if (confirmManual && !isValidTrackingDayCount(form.confirm_days)) {
      needs.push(combined ? "the combined window" : "the confirm window");
    }
    if (needs.length > 0) {
      setTrackingPeriodSaveError(
        `Enter a whole number of days between ${MIN_TRACKING_PERIOD_DAYS} and ${MAX_TRACKING_PERIOD_DAYS} for ${[...new Set(needs)].join(" and ")}.`,
      );
      return;
    }
    // Two-step mirrors the combined value into the hidden tracking field so both
    // API day-count invariants stay satisfied.
    const manualDays =
      trackingManual || confirmManual
        ? resolveManualTrackingPeriodDays({
            flow_type: form.flow_type,
            tracking_days: trackingManual
              ? form.tracking_days
              : (form.tracking_days ?? form.confirm_days),
            confirm_days: confirmManual
              ? form.confirm_days
              : (form.confirm_days ?? form.tracking_days),
          })
        : null;
    setSavingTrackingPeriod(true);
    setTrackingPeriodSaveError(null);
    try {
      const fd = new FormData();
      // Legacy switch stays in step: 'manual' when EITHER window is pinned, so an
      // older client or reader that only knows this field is not misled.
      fd.append(
        "tracking_period_mode",
        trackingManual || confirmManual ? "manual" : "auto",
      );
      fd.append("tracking_mode", trackingManual ? "manual" : "auto");
      fd.append("confirm_mode", confirmManual ? "manual" : "auto");
      if (manualDays) {
        // Day counts only travel when a window is pinned; an auto save leaves the
        // stored values untouched server-side (absent key = no change).
        if (trackingManual) {
          fd.append("tracking_days", String(manualDays.tracking_days));
        }
        if (confirmManual) {
          fd.append("confirm_days", String(manualDays.confirm_days));
        }
      }
      // Flow + subtitles always travel: an empty subtitle is an explicit
      // clear back to the default caption (coerceOptionalText semantics).
      fd.append("flow_type", form.flow_type);
      fd.append("tracking_subtitle", form.tracking_subtitle ?? "");
      fd.append("confirm_subtitle", form.confirm_subtitle ?? "");
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          tracking_period_mode:
            form.tracking_mode === "manual" || form.confirm_mode === "manual"
              ? "manual"
              : "auto",
          tracking_mode: form.tracking_mode,
          confirm_mode: form.confirm_mode,
          tracking_days: manualDays?.tracking_days ?? form.tracking_days,
          confirm_days: manualDays?.confirm_days ?? form.confirm_days,
          flow_type: form.flow_type,
          tracking_subtitle: form.tracking_subtitle,
          confirm_subtitle: form.confirm_subtitle,
        },
      }));
      if (manualDays) {
        setForm((prev) => ({
          ...prev,
          tracking_days: manualDays.tracking_days,
          confirm_days: manualDays.confirm_days,
        }));
      }
      setEditingTrackingPeriod(false);
      fetchOffers();
      toast.success("Tracking period updated successfully");
    } catch (err) {
      devError("Failed to update tracking period:", err);
      setTrackingPeriodSaveError(
        getApiErrorMessage(
          err,
          "Could not update tracking period. Please try again.",
        ),
      );
    } finally {
      setSavingTrackingPeriod(false);
    }
  };

  // Logos & media: read-only previews by default with its own Edit → Cancel/Save
  // (mirrors the Policy section). Save uploads only the image fields via an
  // independent partial PATCH, separate from the form-wide "Save changes".
  const [editingMedia, setEditingMedia] = useState(false);
  const [savingMedia, setSavingMedia] = useState(false);
  const [mediaSaveError, setMediaSaveError] = useState<string | null>(null);
  const [mediaSnapshot, setMediaSnapshot] = useState<Pick<
    OfferRequestForm,
    "logo_desktop" | "logo_mobile" | "logo_circle" | "banner" | "banner_mobile"
  > | null>(null);

  const beginEditMedia = () => {
    setMediaSnapshot({
      logo_desktop: form.logo_desktop,
      logo_mobile: form.logo_mobile,
      logo_circle: form.logo_circle,
      banner: form.banner,
      banner_mobile: form.banner_mobile,
    });
    setMediaSaveError(null);
    setEditingMedia(true);
  };

  const cancelEditMedia = () => {
    if (mediaSnapshot) {
      setForm((prev) => ({ ...prev, ...mediaSnapshot }));
    }
    setMediaSaveError(null);
    setEditingMedia(false);
  };

  const saveMediaEdit = async () => {
    if (!form.id) return;
    setSavingMedia(true);
    setMediaSaveError(null);
    try {
      const fd = new FormData();
      if (form.logo_desktop) fd.append("logo_desktop", form.logo_desktop);
      if (form.banner) fd.append("banner", form.banner);
      await client.patch(
        `/admin/update-offer/${form.id}`,
        fd,
        multipartPostConfig(),
      );
      // Re-baseline the image fields so the form-wide "Save changes" doesn't
      // re-flag these now-persisted uploads as dirty.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          logo_desktop: form.logo_desktop,
          logo_mobile: form.logo_mobile,
          logo_circle: form.logo_circle,
          banner: form.banner,
          banner_mobile: form.banner_mobile,
        },
      }));
      setEditingMedia(false);
      fetchOffers();
      toast.success("Media updated successfully");
    } catch (err) {
      devError("Failed to update media:", err);
      const message = getApiErrorMessage(
        err,
        "Could not update media. Please try again, or contact an administrator if it continues.",
      );
      setMediaSaveError(message);
      toast.error(message);
    } finally {
      setSavingMedia(false);
    }
  };
  // Info from partner: read-only by default with its own Edit → Cancel/Save
  // (mirrors the Policy section). Save persists the brand-level affiliate
  // network/store + tracking_link; the API regenerates app_deeplink (#1203).
  const [editingTracking, setEditingTracking] = useState(false);
  const [savingTracking, setSavingTracking] = useState(false);
  const [trackingSnapshot, setTrackingSnapshot] = useState<{
    affiliate_network_id: string;
    deeplink_store_id: string;
    deeplink: string | null;
    affiliateUrl: string | null;
    merchantDomains: string | null;
    shopNowUrl: string | null;
  } | null>(null);
  const [trackingSaveError, setTrackingSaveError] = useState<string | null>(
    null,
  );
  // #3054: the API's refusal of the Shop now page, shown beside that field.
  const [shopNowUrlError, setShopNowUrlError] = useState<string | null>(null);

  const beginEditTracking = () => {
    setTrackingSnapshot({
      affiliate_network_id: form.affiliate_network_id,
      deeplink_store_id: form.deeplink_store_id,
      deeplink:
        deeplinkOverride && offer && deeplinkOverride.offerId === offer._id
          ? deeplinkOverride.value
          : null,
      affiliateUrl:
        affiliateUrlOverride &&
        offer &&
        affiliateUrlOverride.offerId === offer._id
          ? affiliateUrlOverride.value
          : null,
      merchantDomains:
        merchantDomainsOverride &&
        offer &&
        merchantDomainsOverride.offerId === offer._id
          ? merchantDomainsOverride.value
          : null,
      shopNowUrl:
        shopNowUrlOverride && offer && shopNowUrlOverride.offerId === offer._id
          ? shopNowUrlOverride.value
          : null,
    });
    setTrackingSaveError(null);
    setShopNowUrlError(null);
    setEditingTracking(true);
  };

  const cancelEditTracking = () => {
    if (trackingSnapshot) {
      setForm((prev) => ({
        ...prev,
        affiliate_network_id: trackingSnapshot.affiliate_network_id,
        deeplink_store_id: trackingSnapshot.deeplink_store_id,
      }));
      setDeeplinkOverride(
        trackingSnapshot.deeplink !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.deeplink }
          : null,
      );
      setAffiliateUrlOverride(
        trackingSnapshot.affiliateUrl !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.affiliateUrl }
          : null,
      );
      setMerchantDomainsOverride(
        trackingSnapshot.merchantDomains !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.merchantDomains }
          : null,
      );
      setShopNowUrlOverride(
        trackingSnapshot.shopNowUrl !== null && offer
          ? { offerId: offer._id, value: trackingSnapshot.shopNowUrl }
          : null,
      );
    }
    setTrackingSaveError(null);
    setShopNowUrlError(null);
    setEditingTracking(false);
  };

  const saveTrackingEdit = async () => {
    if (!form.id) return;
    setSavingTracking(true);
    setTrackingSaveError(null);
    setShopNowUrlError(null);
    try {
      const fd = new FormData();
      fd.append(
        "affiliate_network_id",
        form.affiliate_network_id.trim() || "involve_asia",
      );
      fd.append("deeplink_store_id", form.deeplink_store_id.trim() || "global");
      // Brand-level only (#1203/#1204): one affiliate tracking URL per offer.
      // Product-type rows differ by cashback rate, not by tracking URL. The
      // GoGoCash app deeplink is regenerated server-side from network/store/rate.
      // Only send a real URL: the API keeps the existing tracking_link when the
      // value is empty, so an accidental blank never wipes it.
      const raw = affiliateUrlDraft.trim();
      if (raw) fd.append("tracking_link", raw);
      if (merchantDomainsOverride !== null) {
        fd.append("merchant_domains", merchantDomainsDraft);
      }
      // #3054: sent only when edited since the last save, so this save never
      // wipes a page it did not touch. An empty value clears it (the API stores
      // null).
      const shopNowUrl = shopNowUrlDraft.trim();
      if (shopNowUrlEdited) {
        fd.append("shop_now_url", shopNowUrl);
      }
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      // Re-baseline saved fields so the form-wide "Save changes" doesn't
      // re-flag this now-persisted partner info as dirty.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          affiliate_network_id: form.affiliate_network_id,
          deeplink_store_id: form.deeplink_store_id,
        },
      }));
      // #1331 — `fetchOffers` only invalidates the offers LIST query; it never
      // writes the refreshed row back into the parent's `openModal`/`form`
      // snapshot this field reads from. Clearing the override therefore snapped
      // the input back to the pre-edit `offer.tracking_link` the instant Save
      // returned, so a correctly-persisted edit looked like it reverted. Retain
      // the just-saved values instead. A blank tracking URL legitimately keeps
      // the server-side value, so fall back to the snapshot only then.
      setAffiliateUrlOverride(
        raw && offer ? { offerId: offer._id, value: raw } : null,
      );
      // Same pattern shop_now_url had before its edited flag was split out
      // (#3054): this override stays set after a save, so a later save in this
      // mount sends merchant_domains again. Left as it is.
      setMerchantDomainsOverride(
        merchantDomainsOverride !== null && offer
          ? { offerId: offer._id, value: merchantDomainsDraft }
          : null,
      );
      // #3054: a save that sent the page clears the edited flag and keeps the
      // page on show, so a later untouched save does not send it again.
      if (shopNowUrlEdited && offer) {
        setShopNowUrlSaved({ offerId: offer._id, value: shopNowUrl });
      }
      setShopNowUrlOverride(null);
      setDeeplinkOverride(null);
      setEditingTracking(false);
      fetchOffers();
      toast.success("Partner info updated successfully");
    } catch (err) {
      devError("Failed to update partner info:", err);
      // #3054: a refused Shop now page shows beside its field, and focus moves to
      // that field, including for a 400 that names the field.
      const shopNowError = shopNowUrlFieldError(err);
      if (shopNowError !== null) {
        setShopNowUrlError(shopNowError);
        shopNowFieldRef.current?.querySelector("input")?.focus();
        return;
      }
      // Surface the API's actual message. The hardcoded string here is exactly
      // why #516 went undiagnosed — a 400 naming the rejected fields
      // (affiliate_network_id / deeplink_store_id) was hidden behind "Please try
      // again", so nobody saw the cause.
      setTrackingSaveError(
        getApiErrorMessage(
          err,
          "Could not update partner info. Please try again, or contact an administrator if it continues.",
        ),
      );
    } finally {
      setSavingTracking(false);
    }
  };

  // Brand Info: read-only by default with its own Edit → Cancel/Save (mirrors the
  // Policy/Info-from-partner sections). Save persists the brand fields + display
  // tags via a partial PATCH; the form-wide "Save changes" in the header still
  // saves everything else.
  const [editingBrand, setEditingBrand] = useState(false);
  const [savingBrand, setSavingBrand] = useState(false);
  // Remount brand edit controls so uncontrolled fields re-read form after Cancel.
  const [brandEditKey, setBrandEditKey] = useState(0);
  const [brandSnapshot, setBrandSnapshot] = useState<{
    offer_name_display: string;
    lookup_value: string;
    disabled: boolean;
    extra_store: boolean;
    is_platform: boolean;
    cashback_allowed: boolean | null;
    offer_display_tags: OfferDisplayTags;
    syncLookup: boolean;
  } | null>(null);
  const [brandSaveError, setBrandSaveError] = useState<string | null>(null);

  const beginEditBrand = () => {
    setBrandSnapshot({
      offer_name_display: form.offer_name_display,
      lookup_value: form.lookup_value ?? "",
      disabled: form.disabled,
      extra_store: form.extra_store,
      is_platform: form.is_platform ?? false,
      cashback_allowed: form.cashback_allowed ?? null,
      offer_display_tags: { ...form.offer_display_tags },
      syncLookup: syncLookupFromBrandCountry,
    });
    setBrandSaveError(null);
    setEditingBrand(true);
    setBrandEditKey((k) => k + 1);
  };

  const cancelEditBrand = () => {
    if (brandSnapshot) {
      setForm((prev) => ({
        ...prev,
        offer_name_display: brandSnapshot.offer_name_display,
        lookup_value: brandSnapshot.lookup_value,
        disabled: brandSnapshot.disabled,
        extra_store: brandSnapshot.extra_store,
        is_platform: brandSnapshot.is_platform,
        cashback_allowed: brandSnapshot.cashback_allowed,
        offer_display_tags: brandSnapshot.offer_display_tags,
      }));
      setSyncLookupFromBrandCountry(brandSnapshot.syncLookup);
    }
    setBrandSaveError(null);
    setBrandEditKey((k) => k + 1);
    setEditingBrand(false);
  };

  const saveBrandEdit = async () => {
    if (!form.id) return;
    const validationMessage = inBrand
      ? null
      : brandSectionSaveBlockedMessage(form.offer_name_display);
    if (validationMessage) {
      setBrandSaveError(validationMessage);
      return;
    }
    setSavingBrand(true);
    setBrandSaveError(null);
    try {
      const fd = new FormData();
      fd.append("lookup_value", form.lookup_value ?? "");
      fd.append("disabled", String(form.disabled));
      // #3112: only a real Yes/No is sent; "not answered" is never saved.
      if (typeof form.cashback_allowed === "boolean") {
        fd.append("cashback_allowed", String(form.cashback_allowed));
      }
      // On a brand's programme page the name, tags, Top Brands and Platform
      // brand are the brand's, set on the brand page: never sent from here.
      if (!inBrand) {
        fd.append("offer_name_display", form.offer_name_display);
        fd.append("extra_store", String(form.extra_store));
        fd.append("is_platform", String(form.is_platform ?? false));
        // #728/#724: keep brand_category_enabled in lockstep with the picked label.
        fd.append(
          "offer_display_tags",
          JSON.stringify(normalizeBrandCategoryTags(form.offer_display_tags)),
        );
      }
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      // Re-baseline so the form-wide "Save changes" doesn't re-flag these.
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          offer_name_display: form.offer_name_display,
          lookup_value: form.lookup_value ?? "",
          disabled: form.disabled,
          extra_store: form.extra_store,
          is_platform: form.is_platform ?? false,
          cashback_allowed: form.cashback_allowed ?? null,
          offer_display_tags: { ...form.offer_display_tags },
        },
      }));
      setEditingBrand(false);
      setBrandEditKey((k) => k + 1);
      fetchOffers();
      toast.success("Brand info updated successfully");
    } catch (err) {
      devError("Failed to update brand info:", err);
      setBrandSaveError(
        getApiErrorMessage(
          err,
          "Could not update brand info. Please try again.",
        ),
      );
    } finally {
      setSavingBrand(false);
    }
  };

  // #3112: an Off programme cannot be switched on until "Partner allows
  // cashback" is answered (the API refuses with 409). Judged against the
  // saved state, so switching a live programme off and back on is never
  // blocked, as on the server.
  const brandSwitchOnLocked =
    offer?.disabled === true &&
    form.disabled &&
    typeof form.cashback_allowed !== "boolean";

  // A synced draft's suggested partner name has not been saved yet, even if
  // the admin accepts it without retyping. Opening Edit must allow that save.
  const unsavedDraftName =
    editingBrand &&
    !inBrand &&
    !offer?.offer_name_display?.trim() &&
    !offer?.offer_name?.trim() &&
    Boolean(form.offer_name_display?.trim());
  // Whether the Brand Info fields changed since Edit was opened (drives the
  // section Save button: disabled + "No changes" until something is edited).
  const brandDirty =
    unsavedDraftName ||
    isBrandSectionDirty(
      {
        offer_name_display: form.offer_name_display,
        lookup_value: form.lookup_value ?? "",
        disabled: form.disabled,
        extra_store: form.extra_store,
        is_platform: form.is_platform ?? false,
        cashback_allowed: form.cashback_allowed ?? null,
        offer_display_tags: form.offer_display_tags,
        syncLookup: syncLookupFromBrandCountry,
      },
      brandSnapshot,
    );

  // Cashback Management edit toggle — locks/unlocks the fields. Save persists
  // commission/max-cap/product-type lines via a partial PATCH (mirrors Brand Info).
  const [editingCashback, setEditingCashback] = useState(false);
  const [savingCashback, setSavingCashback] = useState(false);
  const [cashbackSaveError, setCashbackSaveError] = useState<string | null>(
    null,
  );
  // Bump to remount the locked fieldset so uncontrolled controls (the Switch's
  // defaultChecked, defaultValue inputs) re-read the form after a Cancel revert.
  const [cashbackEditKey, setCashbackEditKey] = useState(0);
  const [shopbackPercentDraft, setShopbackPercentDraft] = useState("");
  const [shopbackAsOfDraft, setShopbackAsOfDraft] = useState("");
  const [shopbackCaveatDraft, setShopbackCaveatDraft] =
    useState<OfferCompetitorCaveat>("in_app_only");
  // #2849: Max cap is a switch here too, as on Create brand. The amount is
  // kept as the typed text, so a "." survives typing ("7.5" saves 7.5, never
  // 75). Off saves 0, which the API reads as Off; an absent max_cap keeps the
  // old cap on the server.
  const [maxCapOn, setMaxCapOn] = useState(false);
  const [maxCapText, setMaxCapText] = useState("");
  const capCurrency = maxCapCurrency(offer?.currency);
  // #5438 (review round 3, L3): a saved cap reads in the currency it was
  // typed in once the API recorded it; a cap typed now is in `capCurrency`,
  // the one the save is checked in.
  const savedCapCurrency = offer
    ? adminV2ProgramCapCurrency(offer)
    : capCurrency;
  const capsTypedElsewhere =
    savedCapCurrency !== capCurrency
      ? capsTypedInAnotherCurrency(savedCapCurrency, capCurrency)
      : null;
  // #4365: the upsize Max cap is counted in `capCurrency` too. The partner
  // cap on this page is in the partner's currency, so when that differs (a
  // VND shop's caps are in USD) the help says to convert it first.
  const partnerCurrency = offer?.currency?.trim().toUpperCase() ?? "";
  const upsizeCapHelp = `Maximum cap offered to users during the promo, in ${capCurrency}. Enter the value already reduced by ${feePercent}% from the affiliate partner cap${
    partnerCurrency && partnerCurrency !== capCurrency
      ? `, converted from ${partnerCurrency} to ${capCurrency}`
      : ""
  }.${capsTypedElsewhere ? ` ${capsTypedElsewhere}` : ""}`;
  const [cashbackSnapshot, setCashbackSnapshot] = useState<
    | (Pick<
        OfferRequestForm,
        | "commission_store"
        | "all_product_types"
        | "max_cap"
        | "product_types"
        | "commission_entry_mode"
        | "competitor_rates"
      > & { commissionRaw: string; maxCapOn: boolean; maxCapText: string })
    | null
  >(null);

  const beginEditCashback = () => {
    const existingShopback = shopbackRateFromList(form.competitor_rates);
    setShopbackPercentDraft(
      existingShopback != null ? String(existingShopback.net_rate_percent) : "",
    );
    setShopbackAsOfDraft(existingShopback?.as_of ?? "");
    setShopbackCaveatDraft(existingShopback?.caveat ?? "in_app_only");
    const savedCapOn = form.max_cap != null && form.max_cap > 0;
    const savedCapText = savedCapOn ? String(form.max_cap) : "";
    setMaxCapOn(savedCapOn);
    setMaxCapText(savedCapText);
    setCashbackSnapshot({
      commission_store: form.commission_store,
      all_product_types: form.all_product_types,
      max_cap: form.max_cap,
      product_types: form.product_types,
      commission_entry_mode: form.commission_entry_mode,
      competitor_rates: form.competitor_rates,
      commissionRaw,
      maxCapOn: savedCapOn,
      maxCapText: savedCapText,
    });
    setCashbackSaveError(null);
    setEditingCashback(true);
    if (
      form.commission_entry_mode === "auto" &&
      (form.commission_store == null || form.commission_store === 0) &&
      !commissionRaw.trim()
    ) {
      void syncAutoCommissionFromPartner();
    }
  };

  const cancelEditCashback = () => {
    if (cashbackSnapshot) {
      setForm((prev) => ({
        ...prev,
        commission_store: cashbackSnapshot.commission_store,
        all_product_types: cashbackSnapshot.all_product_types,
        max_cap: cashbackSnapshot.max_cap,
        product_types: cashbackSnapshot.product_types,
        commission_entry_mode: cashbackSnapshot.commission_entry_mode,
        competitor_rates: cashbackSnapshot.competitor_rates,
      }));
      setCommissionRaw(cashbackSnapshot.commissionRaw);
      setCommissionManualText(
        cashbackSnapshot.commission_store != null
          ? formatPercentAmount(cashbackSnapshot.commission_store)
          : "",
      );
      setMaxCapOn(cashbackSnapshot.maxCapOn);
      setMaxCapText(cashbackSnapshot.maxCapText);
    }
    setCashbackSaveError(null);
    setCashbackEditKey((k) => k + 1);
    setEditingCashback(false);
  };

  const saveCashbackEdit = async () => {
    if (!form.id) return;
    const percentRaw = shopbackPercentDraft.trim();
    const parsedPercent = Number(percentRaw);
    const hasShopbackRate = percentRaw !== "" && Number.isFinite(parsedPercent);
    if (hasShopbackRate) {
      if (parsedPercent < 0 || parsedPercent > 100) {
        setCashbackSaveError("competitor_rates net_rate_percent must be 0–100");
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(shopbackAsOfDraft)) {
        setCashbackSaveError("competitor_rates as_of must be YYYY-MM-DD");
        return;
      }
    }
    // #2849: an untouched Max cap is saved as it was loaded, so a legacy cap
    // outside the 7-digit, 2-decimal rule never blocks a commission save. A
    // touched one: Off saves 0, which the API stores and reads as Off (no
    // shop cap; the platform-wide safety cap applies), and On saves exactly
    // the typed amount, or nothing is saved.
    const maxCapTouched =
      cashbackSnapshot != null &&
      (maxCapOn !== cashbackSnapshot.maxCapOn ||
        maxCapText !== cashbackSnapshot.maxCapText);
    let maxCapToSave = form.max_cap;
    if (maxCapTouched) {
      if (maxCapOn) {
        const typed = parseMaxCapAmount(maxCapText);
        if (typed == null) {
          // A comma is never a digit or a dot: it gets its own message.
          setCashbackSaveError(
            maxCapHasComma(maxCapText)
              ? MAX_CAP_USE_DOT_MESSAGE
              : MAX_CAP_REQUIRED_MESSAGE,
          );
          return;
        }
        maxCapToSave = typed;
      } else {
        maxCapToSave = 0;
      }
    }
    const competitorRates = upsertShopbackRate(
      form.competitor_rates,
      hasShopbackRate
        ? {
            platform: "shopback",
            net_rate_percent: Number(parsedPercent.toFixed(2)),
            as_of: shopbackAsOfDraft,
            caveat: shopbackCaveatDraft,
          }
        : null,
    );
    setSavingCashback(true);
    setCashbackSaveError(null);
    try {
      const fd = new FormData();
      appendCashbackPatchFields(fd, {
        commission_store: commissionStore,
        max_cap: maxCapToSave,
        all_product_types: form.all_product_types,
        product_types: form.product_types,
        competitor_rates: competitorRates,
      });
      await client.patch(`/admin/update-offer/${form.id}`, fd, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      });
      setForm((prev) => ({
        ...prev,
        commission_store: commissionStore,
        max_cap: maxCapToSave,
        competitor_rates: competitorRates,
      }));
      setFormBaseline((prev) => ({
        ...prev,
        snapshot: {
          ...prev.snapshot,
          commission_store: commissionStore,
          all_product_types: form.all_product_types,
          max_cap: maxCapToSave,
          product_types: form.product_types,
          commission_entry_mode: form.commission_entry_mode,
          competitor_rates: competitorRates,
        },
      }));
      setOpenModal((prev) =>
        prev && typeof prev === "object"
          ? {
              ...prev,
              commission_store: commissionStore,
              max_cap: maxCapToSave,
              all_product_types: form.all_product_types,
              product_types: form.product_types,
              competitor_rates: competitorRates,
            }
          : prev,
      );
      setEditingCashback(false);
      fetchOffers();
      toast.success("Cashback updated successfully");
    } catch (err) {
      devError("Failed to update cashback:", err);
      setCashbackSaveError(
        getApiErrorMessage(err, "Could not update cashback. Please try again."),
      );
    } finally {
      setSavingCashback(false);
    }
  };

  const cashbackShopbackSnapshot = shopbackRateFromList(
    cashbackSnapshot?.competitor_rates,
  );
  // Compares what Save would send with what was loaded, so a brand whose saved
  // commission disagrees with its highest row opens Save ready to correct it.
  const cashbackDirty =
    !!cashbackSnapshot &&
    (isDirty(
      {
        commission_store: commissionStore,
        all_product_types: form.all_product_types,
        max_cap: form.max_cap,
        product_types: form.product_types,
        commission_entry_mode: form.commission_entry_mode,
        competitor_rates: form.competitor_rates,
        commissionRaw,
        maxCapOn,
        maxCapText,
      },
      cashbackSnapshot,
    ) ||
      shopbackPercentDraft !==
        (cashbackShopbackSnapshot != null
          ? String(cashbackShopbackSnapshot.net_rate_percent)
          : "") ||
      shopbackAsOfDraft !== (cashbackShopbackSnapshot?.as_of ?? "") ||
      shopbackCaveatDraft !==
        (cashbackShopbackSnapshot?.caveat ?? "in_app_only"));
  // Older brands can hold a saved rate that no row matches. Customers see the
  // saved rate, so say so rather than let a Cashback save move it silently.
  // While editing, `form` is the working copy, so read the rate from Edit time.
  const savedCommission =
    editingCashback && cashbackSnapshot
      ? cashbackSnapshot.commission_store
      : form.commission_store;
  const savedCommissionNotice =
    rowCommissionStore != null &&
    savedCommission != null &&
    savedCommission !== rowCommissionStore
      ? ` Customers still see the saved ${formatPercentAmount(savedCommission)}% until Cashback is saved.`
      : "";

  // Upsize event edit toggle — mirrors Cashback (section Save persists via PATCH).
  const [editingUpsize, setEditingUpsize] = useState(false);
  /** #6498 — "now" for the upsize window, read on load and again on Edit. */
  const [upsizeNowMs, setUpsizeNowMs] = useState(() => Date.now());
  const [savingUpsize, setSavingUpsize] = useState(false);
  const [upsizeSaveError, setUpsizeSaveError] = useState<string | null>(null);
  const [upsizeEditKey, setUpsizeEditKey] = useState(0);
  const [upsizeSnapshot, setUpsizeSnapshot] = useState<
    | (Pick<
        OfferRequestForm,
        | "upsize_all_product_types"
        | "upsize_product_types"
        | "upsize_start_date"
        | "upsize_end_date"
        | "upsize_start_time"
        | "upsize_end_time"
        | "upsize_special_commission"
        | "upsize_max_cap"
      > & { launched: boolean })
    | null
  >(null);

  const beginEditUpsize = () => {
    setUpsizeSnapshot({
      upsize_all_product_types: form.upsize_all_product_types,
      upsize_product_types: form.upsize_product_types,
      upsize_start_date: form.upsize_start_date,
      upsize_end_date: form.upsize_end_date,
      upsize_start_time: form.upsize_start_time,
      upsize_end_time: form.upsize_end_time,
      upsize_special_commission: form.upsize_special_commission,
      upsize_max_cap: form.upsize_max_cap,
      launched: upsizeLaunched,
    });
    // #6498 — an ended period is not reused: clear its dates so a new one is
    // picked (today onwards). Cancel puts the saved dates back.
    const nowMs = Date.now();
    setUpsizeNowMs(nowMs);
    if (isUpsizeEnded(form, nowMs)) {
      setForm((prev) => ({
        ...prev,
        upsize_start_date: null,
        upsize_end_date: null,
        upsize_start_time: null,
        upsize_end_time: null,
      }));
    }
    setUpsizeSaveError(null);
    setEditingUpsize(true);
  };

  const cancelEditUpsize = () => {
    if (upsizeSnapshot) {
      const { launched, ...fields } = upsizeSnapshot;
      setForm((prev) => ({ ...prev, ...fields }));
      setUpsizeLaunched(launched);
    }
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
    setUpsizeSaveError(null);
    setUpsizeEditKey((k) => k + 1);
    setEditingUpsize(false);
  };

  /** PATCH the upsize fields, then record them as the saved state. */
  const persistUpsize = async (fields: UpsizePatchFields) => {
    const fd = new FormData();
    // #4365: a positive upsize Max cap goes with the currency this form
    // shows, so the API refuses it if the program's currency has changed.
    appendUpsizePatchFields(fd, fields, capCurrency);
    // #6498: the upsize-only save, open to every admin who manages brands.
    await client.patch(`/admin/offer/${form.id}/upsize`, fd, {
      headers: {
        "Content-Type": "multipart/form-data",
      },
    });
    setFormBaseline((prev) => ({
      ...prev,
      snapshot: { ...prev.snapshot, ...fields },
    }));
    setOpenModal((prev) =>
      prev && typeof prev === "object" ? { ...prev, ...fields } : prev,
    );
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
    setEditingUpsize(false);
    fetchOffers();
  };

  const saveUpsizeEdit = async () => {
    if (!form.id) return;
    setSavingUpsize(true);
    setUpsizeSaveError(null);
    try {
      await persistUpsize({
        upsize_start_date: form.upsize_start_date,
        upsize_end_date: form.upsize_end_date,
        upsize_start_time: form.upsize_start_time,
        upsize_end_time: form.upsize_end_time,
        upsize_all_product_types: form.upsize_all_product_types,
        upsize_special_commission: form.upsize_special_commission,
        upsize_max_cap: form.upsize_max_cap,
        upsize_product_types: form.upsize_product_types,
      });
      toast.success("Upsize event updated successfully");
    } catch (err) {
      devError("Failed to update upsize event:", err);
      setUpsizeSaveError(
        getApiErrorMessage(
          err,
          "Could not update upsize event. Please try again.",
        ),
      );
    } finally {
      setSavingUpsize(false);
    }
  };

  /** #6498 — clear an upsize whose period is over, so it is gone, not left on show. */
  const removeEndedUpsize = async () => {
    if (!form.id) return;
    const cleared: UpsizePatchFields = {
      upsize_start_date: null,
      upsize_end_date: null,
      upsize_start_time: null,
      upsize_end_time: null,
      upsize_all_product_types: true,
      upsize_special_commission: null,
      upsize_max_cap: null,
      upsize_product_types: [],
    };
    setSavingUpsize(true);
    setUpsizeSaveError(null);
    try {
      await persistUpsize(cleared);
      setForm((prev) => ({ ...prev, ...cleared }));
      setUpsizeLaunched(false);
      toast.success("Upsize removed");
    } catch (err) {
      devError("Failed to remove upsize event:", err);
      setUpsizeSaveError(
        getApiErrorMessage(
          err,
          "Could not remove the upsize. Please try again.",
        ),
      );
    } finally {
      setSavingUpsize(false);
    }
  };

  const upsizeDirty =
    !!upsizeSnapshot &&
    (upsizeLaunched !== upsizeSnapshot.launched ||
      isDirty(
        {
          upsize_all_product_types: form.upsize_all_product_types,
          upsize_product_types: form.upsize_product_types,
          upsize_start_date: form.upsize_start_date,
          upsize_end_date: form.upsize_end_date,
          upsize_start_time: form.upsize_start_time,
          upsize_end_time: form.upsize_end_time,
          upsize_special_commission: form.upsize_special_commission,
          upsize_max_cap: form.upsize_max_cap,
        },
        {
          upsize_all_product_types: upsizeSnapshot.upsize_all_product_types,
          upsize_product_types: upsizeSnapshot.upsize_product_types,
          upsize_start_date: upsizeSnapshot.upsize_start_date,
          upsize_end_date: upsizeSnapshot.upsize_end_date,
          upsize_start_time: upsizeSnapshot.upsize_start_time,
          upsize_end_time: upsizeSnapshot.upsize_end_time,
          upsize_special_commission: upsizeSnapshot.upsize_special_commission,
          upsize_max_cap: upsizeSnapshot.upsize_max_cap,
        },
      ));

  /** #468 — after save, hide setup controls until Edit. */
  const upsizeSavedReadOnly = !editingUpsize && offerFormHasUpsize(form);
  /** #6498 — a saved upsize whose period is over: members no longer see it. */
  const upsizeEndedReadOnly =
    upsizeSavedReadOnly && isUpsizeEnded(form, upsizeNowMs);
  /** #6498 — schedule the future, not the past. */
  const upsizeDateLimits = upsizeDateBounds(
    {
      startDate: form.upsize_start_date,
      savedStartDate:
        upsizeSnapshot?.upsize_start_date ?? form.upsize_start_date,
      savedEndDate: upsizeSnapshot?.upsize_end_date ?? form.upsize_end_date,
    },
    localTodayIso(new Date(upsizeNowMs)),
  );

  const { data: policyCategories = [], isPending: policyCategoriesPending } =
    useQuery<ResCategoryList[]>({
      queryKey: ["getCategory", "form-offer-policy"],
      queryFn: () => fetcher("/offer/admin/category/list"),
      staleTime: 60_000,
    });

  const categoriesSortedForTags = [...policyCategories].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  /** One option per unique category name (duplicate names would break native select value matching). */
  const categoriesForTagSelect = (() => {
    const seen = new Set<string>();
    const out: ResCategoryList[] = [];
    for (const c of categoriesSortedForTags) {
      const n = c.name.trim();
      if (!n || seen.has(n)) continue;
      seen.add(n);
      out.push(c);
    }
    return out;
  })();

  const offerTagPreviewChips = useMemo(
    () => buildOfferTagPreviewChips(form.offer_display_tags, offer),
    [form.offer_display_tags, offer],
  );

  const legacyBrandCategoryLabel = (() => {
    const cur = form.offer_display_tags.brand_category_label.trim();
    if (!cur) return null;
    if (categoriesForTagSelect.some((c) => c.name === cur)) return null;
    return cur;
  })();

  // Upsize per-product-line draft: the editor edits a transient draft; "Add"
  // commits it into upsize_product_types (the table) and clears it; "Cancel"
  // discards. "Edit" on a table row re-loads it here (editingUpsizeIndex).
  const [upsizeDraft, setUpsizeDraft] =
    useState<UpsizeLineDraft>(EMPTY_UPSIZE_DRAFT);
  const [editingUpsizeIndex, setEditingUpsizeIndex] = useState<number | null>(
    null,
  );

  const updateUpsizeDraft = (patch: Partial<UpsizeLineDraft>) =>
    setUpsizeDraft((d) => ({ ...d, ...patch }));

  const cancelUpsizeDraft = () => {
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
  };

  const addUpsizeDraft = () => {
    if (!upsizeDraft.name.trim()) return;
    // Commit-time recompute: the draft's commission_info was written at typing
    // time with whatever fee was current then (possibly the 30% fallback) —
    // rebuild it from the raw with the fee that is current NOW.
    const { amount_text: amountText, ...draftRow } = upsizeDraft;
    // A cash line (#3129) saves the amount as typed, by the product-type row's
    // rule, and the currency its select showed (THB until another is picked).
    const committedDraft: OfferProductTypeEntry =
      draftRow.pay_in === "cash"
        ? {
            ...draftRow,
            amount:
              amountText === undefined
                ? (draftRow.amount ?? null)
                : cashAmountFromText(amountText),
            currency: draftRow.currency || "THB",
          }
        : (draftRow.commission_raw ?? "").trim()
          ? {
              ...draftRow,
              commission_info: netCommissionFromRaw(
                draftRow.commission_raw ?? "",
                feePercent,
              ),
            }
          : draftRow;
    const editing = editingUpsizeIndex;
    setForm((prev) => {
      const list = prev.upsize_product_types ?? [];
      const next =
        editing !== null && editing < list.length
          ? list.map((row, i) => (i === editing ? committedDraft : row))
          : [...list, committedDraft];
      return { ...prev, upsize_product_types: next };
    });
    setUpsizeDraft(EMPTY_UPSIZE_DRAFT);
    setEditingUpsizeIndex(null);
  };

  const editUpsizeRow = (index: number) => {
    const entry = (form.upsize_product_types ?? [])[index];
    if (!entry) return;
    setUpsizeDraft({ ...entry });
    setEditingUpsizeIndex(index);
  };

  const deleteUpsizeRow = (index: number) =>
    setForm((prev) => ({
      ...prev,
      upsize_product_types: (prev.upsize_product_types ?? []).filter(
        (_, i) => i !== index,
      ),
    }));

  const reorderUpsizeRow = (from: number, to: number) =>
    setForm((prev) => ({
      ...prev,
      upsize_product_types: reorder(prev.upsize_product_types ?? [], from, to),
    }));

  // Default description per product type (for the upsize line's "Default" view).
  const productTypeDescByName = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of form.product_types ?? []) {
      if (!p.is_tagline && p.name.trim())
        map.set(p.name.trim(), (p.description ?? "").trim());
    }
    return map;
  }, [form.product_types]);

  const { data: policiesList = {} } = useQuery<
    unknown,
    Error,
    Record<string, string>
  >({
    queryKey: ["policyList"],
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
    queryKey: ["policyList"],
    queryFn: () => fetcher("/policy/category-list"),
    select: memberShownTermsMapFromCategoryList,
    staleTime: 30_000,
  });

  const policyMode = inferOfferPolicyMode(form.policy_category_id);
  const configuredTemplateTerms = resolveConfiguredOfferPolicyTerms(
    policyMode === "template"
      ? (form.policy_category_id ?? "")
      : templatePolicyCategoryId,
    gogocashPolicyCategoryName,
    policyCategories,
    policiesList,
  );
  // #4968: with no pick the API follows the category of the SAVED
  // brand-category label, so the Terms save compares against that one, never
  // a label still being edited in Brand info.
  const savedPolicyCategoryName = resolveOfferGoGoCashCategoryName(
    formBaseline.snapshot.offer_display_tags.brand_category_label,
    offer?.categories,
  );
  // #4968 H1: what the member app shows for the brand's terms category once
  // the brand stores no text (English first, never the extra terms).
  const memberShownTemplateTerms = resolveConfiguredOfferPolicyTerms(
    policyMode === "template"
      ? (form.policy_category_id ?? "")
      : templatePolicyCategoryId,
    savedPolicyCategoryName,
    policyCategories,
    memberShownPoliciesList,
  );
  const effectiveTemplateTerms =
    policyMode === "template" &&
    !templateTermsTouched &&
    !form.custom_terms?.trim()
      ? configuredTemplateTerms
      : (form.custom_terms ?? "");
  // The brand's effective Terms & Conditions in read-only mode. Template mode
  // can fall back to sample text; Custom Writing never does.
  const policyBaseTerms = resolveOfferPolicyBaseTerms(
    form.policy_category_id ?? "",
    gogocashPolicyCategoryName,
    policyCategories,
    policiesList,
  );
  const policyPreviewText =
    policyMode === "custom"
      ? form.custom_terms?.trim() || "No custom terms have been written yet."
      : form.custom_terms?.trim() || policyBaseTerms || OFFER_MOCK_TERMS;
  // Shared read-only preview box (heading + "Preview" badge + bordered box) so
  // the Terms & Conditions and Note-to-users previews look identical.
  const policyPreviewBox = (
    title: string,
    content: string,
    heightClass = "h-36",
  ) => (
    <div className="border-t border-gray-200 pt-3 dark:border-gray-600">
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
          {title}
        </p>
        <span className="inline-flex items-center rounded-md bg-gray-500/10 px-1.5 py-0.5 text-[11px] font-medium text-gray-500 dark:text-gray-400">
          Preview
        </span>
      </div>
      <div
        className={`${heightClass} overflow-y-auto rounded-lg border border-gray-200 bg-white p-3 text-xs leading-relaxed whitespace-pre-line text-gray-600 dark:border-gray-800 dark:bg-white/[0.03] dark:text-gray-400`}
      >
        {content}
      </div>
    </div>
  );

  if (!openModal) return null;

  const cancelProductTypeDraft = () => {
    setProductTypeDraft(EMPTY_PRODUCT_TYPE_DRAFT);
    setEditingProductIndex(null);
  };

  // Commit the draft into form.product_types: replace the row being edited (in
  // place, preserving its position) or append a new one. Persists on Save changes.
  const addProductTypeDraft = () => {
    if (!productTypeDraft.name.trim()) return;
    if (insertMode === "tagline") {
      const editing = editingProductIndex;
      const taglineEntry = {
        name: productTypeDraft.name.trim(),
        commission_info: "",
        is_tagline: true,
      };
      setForm((prev) => {
        const list = prev.product_types ?? [];
        const next =
          editing !== null && editing < list.length
            ? list.map((row, i) => (i === editing ? taglineEntry : row))
            : [...list, taglineEntry];
        return { ...prev, product_types: next };
      });
      setProductTypeDraft(EMPTY_PRODUCT_TYPE_DRAFT);
      setEditingProductIndex(null);
      toast.success(editing !== null ? "Tagline updated" : "Tagline added");
      return;
    }
    const entry = productTypeDraftToEntry(productTypeDraft, feePercent);
    const editing = editingProductIndex;
    setForm((prev) => {
      const list = prev.product_types ?? [];
      const next =
        editing !== null && editing < list.length
          ? list.map((row, i) => (i === editing ? entry : row))
          : [...list, entry];
      return { ...prev, product_types: next };
    });
    setProductTypeDraft(EMPTY_PRODUCT_TYPE_DRAFT);
    setEditingProductIndex(null);
    toast.success(
      editing !== null ? "Product type updated" : "Product type added",
    );
  };

  // Load a committed row into the draft frame for editing — non-destructive: the
  // row stays in the list and is replaced in place on Update (Cancel discards).
  const editProductTypeRow = (index: number) => {
    const entry = (form.product_types ?? [])[index];
    if (!entry) return;
    if (entry.is_tagline) {
      setInsertMode("tagline");
      setProductTypeDraft({ ...EMPTY_PRODUCT_TYPE_DRAFT, name: entry.name });
    } else {
      setInsertMode("product");
      setProductTypeDraft(productTypeEntryToDraft(entry, feePercent));
    }
    setEditingProductIndex(index);
  };

  const deleteProductTypeRow = (index: number) => {
    setForm((prev) => ({
      ...prev,
      product_types: (prev.product_types ?? []).filter((_, i) => i !== index),
    }));
  };

  // Drag-and-drop: move the row at `from` to `to` (order persists on Save).
  const reorderProductTypeRow = (from: number, to: number) =>
    setForm((prev) => ({
      ...prev,
      product_types: reorder(prev.product_types ?? [], from, to),
    }));

  return (
    <OfferFullscreenCardShell
      bare={pageLayout}
      afterHeader={
        <OfferFormSectionNav
          showReference={Boolean(offer)}
          showMedia={!inBrand && !pageLayout}
        />
      }
      header={
        <div className="flex w-full flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
          <div className="min-w-0 space-y-3">
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
              {offer ? (
                <>
                  <h3
                    className="max-w-full truncate text-[32px] font-semibold tracking-tight text-gray-900 dark:text-white"
                    title={
                      form.offer_name_display?.trim() ||
                      offer.offer_name ||
                      offer._id
                    }
                  >
                    {form.offer_name_display?.trim() ||
                      offer.offer_name ||
                      offer._id}
                  </h3>
                  <span className="rounded-full border border-gray-200 bg-gray-50 px-3 py-0.5 text-base font-medium text-gray-800 dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-200">
                    {canEdit ? "Edit offer" : "View offer"}
                  </span>
                </>
              ) : (
                <h3 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                  {canEdit ? "Edit offer" : "View offer"}
                </h3>
              )}
            </div>
            <p className="max-w-2xl text-sm leading-snug text-pretty text-gray-500 dark:text-gray-400">
              <span className="font-semibold text-gray-900 dark:text-white">
                {canEdit ? "You edit" : "A Super Admin edits"}
              </span>{" "}
              names, caps, tracking links, images, and display tags.{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                Grey / reference blocks
              </span>{" "}
              show partner feed data (not saved from this screen).
            </p>
            <div className="flex flex-wrap gap-2">
              {canEdit ? (
                <span className="inline-flex items-center rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold tracking-wide text-emerald-800 uppercase dark:bg-emerald-500/20 dark:text-emerald-200">
                  Editable fields below
                </span>
              ) : null}
              <span className="inline-flex items-center rounded-md bg-gray-500/10 px-2 py-1 text-[11px] font-semibold tracking-wide text-gray-600 uppercase dark:text-gray-400">
                Partner feed = read-only
              </span>
            </div>
          </div>
          <div className="xsm:flex-row xsm:justify-end flex w-full shrink-0 flex-col gap-2 sm:w-auto sm:items-center sm:gap-2">
            <Button
              className="xsm:w-auto min-h-11 w-full touch-manipulation"
              size="sm"
              variant="outline"
              type="button"
              onClick={() => setOpenModal(false)}
              disabled={isLoading}
            >
              Close
            </Button>
          </div>
        </div>
      }
    >
      <>
        {offer ? (
          <FormOfferBrandReferenceStrip
            offer={offer}
            form={form}
            pageLayout={pageLayout}
          />
        ) : null}

        {canEdit ? null : (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            {canEditUpsize
              ? "Only a Super Admin can change this brand's details. You can set up its upsize."
              : "Only a Super Admin can change this brand's details."}
          </p>
        )}

        <section
          id="offer-section-brand"
          className={sectionSurface(
            `relative space-y-8 rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
            pageLayout,
          )}
        >
          {brandSaveError && (
            <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {brandSaveError}
            </p>
          )}
          {/* Brand info fields — grouped for easier selection */}
          <div>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                {inBrand ? "Programme status" : "Brand Info"}
              </h4>
              <div className="relative z-20 flex shrink-0 flex-wrap items-center gap-2">
                {!editingBrand ? (
                  canEdit ? (
                    <SecondaryButton onClick={beginEditBrand} disabled={!offer}>
                      Edit
                    </SecondaryButton>
                  ) : null
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={cancelEditBrand}
                      disabled={savingBrand}
                      className={CANCEL_ACTION_CLASS}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveBrandEdit()}
                      disabled={savingBrand || !brandDirty}
                      className={SAVE_ACTION_CLASS}
                    >
                      {savingBrand
                        ? "Saving…"
                        : brandDirty
                          ? "Save changes"
                          : "No changes"}
                    </button>
                  </>
                )}
              </div>
            </div>
            {editingBrand ? (
              <>
                {!inBrand && (
                  <div
                    key={`brand-edit-fields-${brandEditKey}`}
                    className="mt-2 space-y-[18px]"
                  >
                    <div>
                      <FieldLabel
                        label="Name of offer"
                        description="Display name shown to users in the app."
                      />
                      <Input
                        type="text"
                        name="offer_name_display"
                        value={form.offer_name_display}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            offer_name_display: e.target.value,
                          }))
                        }
                      />
                    </div>
                    {/* Brand category dropdown — picks the system-category tag; the
                  on/off toggle lives with the other tags under Offer tags. */}
                    <div>
                      <div className="mb-1.5">
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                          Brand category
                        </p>
                        <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                          Partner feed:{" "}
                          <span className="font-medium text-gray-700 dark:text-gray-300">
                            {offer?.categories?.trim() ? offer.categories : "—"}
                          </span>
                          . Pick a system category, or keep “Use partner feed”.
                          Enable the tag under Offer tags.
                        </p>
                      </div>
                      <label
                        htmlFor="offer_tag_brand_category"
                        className="sr-only"
                      >
                        Brand category tag
                      </label>
                      <select
                        id="offer_tag_brand_category"
                        name="offer_tag_brand_category"
                        className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                        value={form.offer_display_tags.brand_category_label}
                        onChange={(e) => {
                          const label = e.target.value;
                          setForm({
                            ...form,
                            offer_display_tags: {
                              ...form.offer_display_tags,
                              brand_category_label: label,
                              // #728/#724: picking a GoGoCash brand category auto-
                              // enables it as the browse + policy key (reverting to
                              // "Use partner feed" disables it). Prevents the
                              // "category set but Active Tags: None" gotcha where a
                              // brand never appears on its category page.
                              brand_category_enabled: label.trim() !== "",
                            },
                          });
                        }}
                        disabled={isLoading || policyCategoriesPending}
                      >
                        <option value="">
                          Use partner feed
                          {offer?.categories?.trim()
                            ? ` (${offer.categories.trim()})`
                            : ""}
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
                  </div>
                )}
                <div className="mt-[18px]">
                  <div className="mb-1.5">
                    <label
                      htmlFor="offer-lookup"
                      className="text-sm font-medium text-gray-800 dark:text-gray-200"
                    >
                      Lookup slug (optional)
                    </label>
                    <p
                      id="offer-lookup-hint"
                      className="mt-0.5 text-xs text-gray-500 dark:text-gray-400"
                    >
                      With the default option on, the slug stays{" "}
                      <code className="rounded bg-gray-100 px-1 py-0.5 text-[0.7rem] dark:bg-white/[0.02]">
                        brandname_countrycode
                      </code>{" "}
                      (lowercase, non-alphanumeric → underscore) and updates
                      when the offer name or country changes.
                    </p>
                  </div>
                  <input
                    id="offer-lookup"
                    type="text"
                    value={form.lookup_value}
                    onChange={(e) =>
                      setForm({ ...form, lookup_value: e.target.value })
                    }
                    readOnly={syncLookupFromBrandCountry}
                    disabled={isLoading}
                    aria-describedby="offer-lookup-hint"
                    title={
                      syncLookupFromBrandCountry
                        ? 'Uncheck "Default: brand + country" to edit manually'
                        : undefined
                    }
                    className="shadow-theme-xs focus:border-brand-300 focus:ring-brand-500/10 h-11 w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm text-gray-800 read-only:bg-gray-50 read-only:text-gray-700 focus:ring-3 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90 dark:read-only:bg-gray-800 dark:read-only:text-gray-200"
                    placeholder="my_brand_th — used in app open URLs"
                  />
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <label
                      htmlFor="offer-sync-lookup"
                      className="flex cursor-pointer items-center gap-2 text-xs text-gray-600 dark:text-gray-400"
                    >
                      <input
                        id="offer-sync-lookup"
                        type="checkbox"
                        checked={syncLookupFromBrandCountry}
                        onChange={(e) =>
                          setSyncLookupFromBrandCountry(e.target.checked)
                        }
                        className="text-brand-600 focus:ring-brand-500 h-4 w-4 rounded border-gray-300 dark:border-gray-600 dark:bg-gray-900"
                      />
                      <span>Default: brand + country (e.g. apple_th)</span>
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          lookup_value: defaultLookupFromBrandAndCountry(
                            prev.offer_name_display,
                            offerCountry,
                          ),
                        }))
                      }
                      disabled={isLoading || syncLookupFromBrandCountry}
                      className="text-brand-600 hover:text-brand-700 dark:text-brand-400 dark:hover:text-brand-300 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Apply once
                    </button>
                  </div>
                </div>
                <div className="mt-[18px]">
                  <CashbackAllowedChoice
                    name={`offer-cashback-allowed-${form.id}`}
                    value={form.cashback_allowed ?? null}
                    onChange={(next) =>
                      setForm((prev) => ({ ...prev, cashback_allowed: next }))
                    }
                    disabled={isLoading}
                  />
                </div>
                {/* #3130 slice D: the programme's dated promotion rules. */}
                <div className="mt-[18px]">
                  <ProgrammeRulesPanel offerId={offer?._id} />
                </div>
                <div className="mt-[18px] flex flex-col gap-5 sm:flex-row sm:flex-wrap sm:items-start sm:gap-6">
                  <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                    <Switch
                      key={`brand-active-${brandEditKey}`}
                      label=""
                      ariaLabel={inBrand ? "Live" : "Active offer"}
                      checked={!form.disabled}
                      disabled={brandSwitchOnLocked}
                      onChange={(checked) =>
                        setForm((prev) => ({ ...prev, disabled: !checked }))
                      }
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                        {inBrand ? "Live" : "Active offer"}
                      </p>
                      <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                        {inBrand
                          ? "On = shown to users. Off = inactive: never chosen as the main link."
                          : "Show this offer to users."}
                      </p>
                      {brandSwitchOnLocked ? (
                        <p className="text-head-sm-desc mt-1 text-amber-700 dark:text-amber-600">
                          {CASHBACK_ALLOWED_SWITCH_ON_REASON}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  {!inBrand && (
                    <>
                      <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                        <Switch
                          key={`brand-top-${brandEditKey}`}
                          label=""
                          checked={form.extra_store}
                          onChange={(checked) =>
                            setForm((prev) => ({
                              ...prev,
                              extra_store: checked,
                            }))
                          }
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                            Top Brands
                          </p>
                          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                            Highlight this offer in top-brand placements in the
                            app.
                          </p>
                        </div>
                      </div>
                      <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                        <Switch
                          key={`brand-platform-${brandEditKey}`}
                          label=""
                          checked={form.is_platform ?? false}
                          onChange={(checked) =>
                            setForm((prev) => ({
                              ...prev,
                              is_platform: checked,
                            }))
                          }
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                            Platform brand
                          </p>
                          <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                            Marketplace such as Shopee, Lazada, or TikTok Shop.
                            Related suggestions show its own shops and products
                            instead of similar brands.
                          </p>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </>
            ) : (
              <dl
                aria-label="Brand Info summary"
                className="mt-2 grid gap-x-6 gap-y-4 sm:grid-cols-2"
              >
                {!inBrand && (
                  <>
                    <div>
                      <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                        Name of offer
                      </dt>
                      <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                        {form.offer_name_display?.trim() || "—"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                        Brand category
                      </dt>
                      <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                        {(() => {
                          // #734: when a GoGoCash brand category overrides the partner
                          // feed, show the two as a linked pair (GoGoCash value +
                          // partner reference) rather than two unrelated labels. The
                          // GoGoCash value is the one that drives browse + policy.
                          const gogocash =
                            form.offer_display_tags.brand_category_label?.trim();
                          const partner = offer?.categories?.trim();
                          if (!gogocash) {
                            return partner
                              ? `Use partner feed (${partner})`
                              : "Use partner feed";
                          }
                          const overrides =
                            partner &&
                            partner.toLowerCase() !== gogocash.toLowerCase();
                          return (
                            <>
                              {gogocash}
                              {overrides ? (
                                <span className="mt-0.5 block text-xs font-normal text-gray-500 dark:text-gray-400">
                                  GoGoCash override — partner feed: {partner}
                                </span>
                              ) : null}
                            </>
                          );
                        })()}
                      </dd>
                    </div>
                  </>
                )}
                <div>
                  <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Lookup slug
                  </dt>
                  <dd className="mt-0.5 text-sm break-all text-gray-900 dark:text-gray-100">
                    {form.lookup_value?.trim() || "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-head-sm-desc font-medium tracking-wide text-gray-600 uppercase dark:text-gray-400">
                    Partner allows cashback
                  </dt>
                  <dd className="text-head-sm mt-0.5 text-gray-900 dark:text-white">
                    {form.cashback_allowed === true
                      ? "Yes"
                      : form.cashback_allowed === false
                        ? "No"
                        : "Not answered"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Visibility
                  </dt>
                  <dd className="mt-1 flex flex-wrap gap-1.5">
                    <span
                      className={`${STATUS_BADGE_BASE} ${
                        form.disabled
                          ? "bg-gray-100 text-gray-600 dark:bg-white/[0.02] dark:text-gray-300"
                          : "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                      }`}
                    >
                      {form.disabled ? "Disabled" : "Active"}
                    </span>
                    {form.extra_store && !inBrand ? (
                      <span
                        className={`${STATUS_BADGE_BASE} bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200`}
                      >
                        Top brand
                      </span>
                    ) : null}
                    {form.is_platform && !inBrand ? (
                      <span
                        className={`${STATUS_BADGE_BASE} bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200`}
                      >
                        Platform
                      </span>
                    ) : null}
                  </dd>
                </div>
                {!inBrand && (
                  <div className="sm:col-span-2">
                    <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                      Active tags
                    </dt>
                    <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                      {offerTagPreviewChips.length > 0 ? (
                        <div className="flex flex-wrap gap-2">
                          {offerTagPreviewChips.map((c, i) => (
                            <span
                              key={`brand-summary-tag-${i}`}
                              className="text-brand-900 dark:bg-brand-950/60 dark:text-brand-100 rounded-full bg-white/90 px-2.5 py-1 text-xs font-medium shadow-sm"
                            >
                              {c}
                            </span>
                          ))}
                        </div>
                      ) : (
                        "None enabled"
                      )}
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </div>

          {editingBrand && !inBrand && (
            <div>
              <div>
                <h4 className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                  Offer tags (merchandising)
                </h4>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                  Optional labels for the offer card in the app: category,
                  promos, and expiry messaging. Editable here; unrelated to
                  partner rates above.
                </p>
                {offerTagPreviewChips.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {offerTagPreviewChips.map((c, i) => (
                      <span
                        key={`tag-preview-${i}`}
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
              </div>
              <div className="mt-4 space-y-5">
                <div>
                  <div className="flex items-start gap-3">
                    <Switch
                      key={`${form.id}-odt-brand`}
                      label=""
                      defaultChecked={
                        form.offer_display_tags.brand_category_enabled
                      }
                      onChange={(e) =>
                        setForm({
                          ...form,
                          offer_display_tags: {
                            ...form.offer_display_tags,
                            brand_category_enabled: e,
                          },
                        })
                      }
                      disabled={isLoading}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                        Brand category
                      </p>
                      <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                        Show the brand-category pill in the app. Pick which
                        category under Brand Info above.
                      </p>
                    </div>
                  </div>
                </div>
                <div>
                  <div className="flex items-start gap-3">
                    <Switch
                      key={`${form.id}-odt-xc`}
                      label=""
                      defaultChecked={
                        form.offer_display_tags.extra_cashback_tag
                      }
                      onChange={(e) =>
                        setForm({
                          ...form,
                          offer_display_tags: {
                            ...form.offer_display_tags,
                            extra_cashback_tag: e,
                          },
                        })
                      }
                      disabled={isLoading}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                        Extra cashback
                      </p>
                      <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                        Show an “extra cashback” style promo tag (separate from
                        Upsize fields below).
                      </p>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex items-start gap-3">
                    <Switch
                      key={`${form.id}-odt-grab`}
                      label=""
                      defaultChecked={form.offer_display_tags.grab_coupon_tag}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          offer_display_tags: {
                            ...form.offer_display_tags,
                            grab_coupon_tag: e,
                          },
                        })
                      }
                      disabled={isLoading}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                        Grab Coupon
                      </p>
                      <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                        Highlight that users can claim a Grab-related coupon for
                        this offer.
                      </p>
                    </div>
                  </div>
                </div>

                <div>
                  <div className="flex items-start gap-3">
                    <Switch
                      key={`${form.id}-odt-exp`}
                      label=""
                      defaultChecked={
                        form.offer_display_tags.expire_in_days_enabled
                      }
                      onChange={(e) =>
                        setForm({
                          ...form,
                          offer_display_tags: {
                            ...form.offer_display_tags,
                            expire_in_days_enabled: e,
                          },
                        })
                      }
                      disabled={isLoading}
                    />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-gray-700 dark:text-gray-400">
                        Expire in X days
                      </p>
                      <p className="mt-0.5 text-xs text-gray-600 dark:text-gray-400">
                        Shows “Expire in {"{n}"} days” on the card. Set the
                        number when enabled.
                      </p>
                      {form.offer_display_tags.expire_in_days_enabled ? (
                        <div className="mt-2 flex max-w-md flex-wrap items-center gap-2">
                          <span className="text-sm text-gray-600 dark:text-gray-400">
                            Expire in
                          </span>
                          <Input
                            type="number"
                            name="offer_tag_expire_days"
                            min="1"
                            className="w-24"
                            value={
                              form.offer_display_tags.expire_in_days == null
                                ? ""
                                : String(form.offer_display_tags.expire_in_days)
                            }
                            onChange={(e) => {
                              const v = e.target.value;
                              setForm({
                                ...form,
                                offer_display_tags: {
                                  ...form.offer_display_tags,
                                  expire_in_days: v === "" ? null : Number(v),
                                },
                              });
                            }}
                            disabled={isLoading}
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
            </div>
          )}
        </section>

        {/* Cashback management, product types & upsize promotion */}
        <div
          id="offer-section-merch"
          className={sectionSurface(
            `border-brand-200/80 bg-brand-50/50 dark:border-brand-800/60 dark:bg-brand-950/25 rounded-xl border border-dashed p-4 ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
            pageLayout,
            "tinted",
          )}
        >
          <section
            id="offer-section-cashback"
            className={`relative space-y-8 ${OFFER_FORM_SECTION_SCROLL_CLASS}`}
          >
            {/* Section actions — pinned top-right; Edit unlocks the fields,
            Save PATCHes cashback to the API, Cancel reverts. */}
            <div className="absolute top-0 right-0 z-10">
              {!editingCashback ? (
                canEdit ? (
                  <SecondaryButton
                    onClick={beginEditCashback}
                    disabled={!offer}
                  >
                    Edit
                  </SecondaryButton>
                ) : null
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={cancelEditCashback}
                    disabled={savingCashback}
                    className={CANCEL_ACTION_CLASS}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveCashbackEdit()}
                    disabled={savingCashback || !cashbackDirty}
                    className={SAVE_ACTION_CLASS}
                  >
                    {savingCashback
                      ? "Saving…"
                      : cashbackDirty
                        ? "Save changes"
                        : "No changes"}
                  </button>
                </div>
              )}
            </div>
            {cashbackSaveError ? (
              <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                {cashbackSaveError}
              </p>
            ) : null}
            {feeIsFallback ? (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                Fee Structure rate unavailable — using the {feePercent}% default
                until it loads.
              </p>
            ) : null}
            {/* #3112 S4: the server's member-rate rule for this programme. */}
            <MemberRateCheckNotice
              offerId={offer?._id}
              savedKey={JSON.stringify([
                formBaseline.snapshot.commission_store ?? null,
                formBaseline.snapshot.product_types ?? null,
              ])}
            />
            <fieldset
              key={cashbackEditKey}
              disabled={!editingCashback || isLoading}
              className="min-w-0 space-y-8"
            >
              {/* Cashback management fields — grouped for easier selection */}
              <div className="space-y-2">
                <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                  Cashback Management
                </h4>
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  The default cashback for this offer (commission %,
                  product-type lines, and max cap). Run a special-period
                  promotion under{" "}
                  <span className="font-medium text-gray-700 dark:text-gray-300">
                    Upsize event
                  </span>
                  .
                </p>

                <div className="min-w-0 space-y-[18px]">
                  {/* Commission entry — grouped for easier selection */}
                  <div>
                    <FieldLabel
                      label="Commission (%)"
                      description={
                        form.commission_entry_mode === "auto"
                          ? `Loads the best partner rate for this merchant on the selected affiliate network (same as Commission Management), then applies −${feePercent}% for the user-facing %.`
                          : `Maximum % offered to users. Enter the value already reduced by ${feePercent}% from the affiliate partner rate.`
                      }
                    />
                    <div className="mb-3 flex min-w-0 items-start gap-3 sm:max-w-md">
                      <Switch
                        key={`${form.id}-all-product-types`}
                        label=""
                        ariaLabel="All product types"
                        onChange={(e) => {
                          // Switching to one rate starts from the rate the
                          // rows were showing.
                          if (e && rowCommissionStore != null) {
                            setCommissionRaw(commissionRawShown);
                            setCommissionManualText(commissionManualShown);
                            setForm({
                              ...form,
                              all_product_types: e,
                              commission_store: rowCommissionStore,
                            });
                            return;
                          }
                          setForm({ ...form, all_product_types: e });
                        }}
                        defaultChecked={form.all_product_types}
                        disabled={isLoading || !editingCashback}
                      />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                          All product types
                        </p>
                        <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                          Use one commission rate and tracking link for all
                          lines. Turn off to add per-row names and commission.
                        </p>
                      </div>
                    </div>
                    <div className="mb-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setForm((prev) => ({
                            ...prev,
                            commission_entry_mode: "auto",
                          }));
                          void syncAutoCommissionFromPartner();
                        }}
                        disabled={
                          isLoading ||
                          commissionLockedToRows ||
                          fetchBestCommission.isPending
                        }
                        aria-pressed={form.commission_entry_mode === "auto"}
                        className={`${
                          form.commission_entry_mode === "auto"
                            ? COMMISSION_MODE_TOGGLE_ACTIVE
                            : COMMISSION_MODE_TOGGLE_INACTIVE
                        } touch-manipulation`}
                      >
                        {fetchBestCommission.isPending
                          ? "Loading partner rate…"
                          : `Auto applying with ${feePercent}% fee`}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            commission_entry_mode: "manual",
                          }))
                        }
                        disabled={isLoading || commissionLockedToRows}
                        aria-pressed={form.commission_entry_mode === "manual"}
                        className={`${
                          form.commission_entry_mode === "manual"
                            ? COMMISSION_MODE_TOGGLE_ACTIVE
                            : COMMISSION_MODE_TOGGLE_INACTIVE
                        } touch-manipulation`}
                      >
                        Manual
                      </button>
                    </div>
                    <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
                      {form.commission_entry_mode === "auto" ? (
                        <>
                          <div className="min-w-0">
                            <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                              Raw %
                            </p>
                            {editingCashback ? (
                              <Input
                                type="text"
                                name="commission_raw"
                                value={commissionRawShown}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  setCommissionRawEdited(true);
                                  setCommissionRaw(v);
                                  const n = Number(v);
                                  setForm((prev) => ({
                                    ...prev,
                                    commission_store:
                                      v.trim() === "" || Number.isNaN(n)
                                        ? null
                                        : applyPlatformFee(n, feePercent),
                                  }));
                                }}
                                disabled={isLoading || commissionLockedToRows}
                                placeholder="e.g. 10"
                              />
                            ) : (
                              <p className={CASHBACK_READONLY_VALUE}>
                                {commissionRawShown.trim()
                                  ? commissionRawShown
                                  : "—"}
                              </p>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                              % after {feePercent}% fee
                            </p>
                            {editingCashback ? (
                              <Input
                                type="text"
                                name="commission_store"
                                value={
                                  commissionStore != null
                                    ? formatPercentAmount(commissionStore)
                                    : ""
                                }
                                disabled
                                placeholder="—"
                              />
                            ) : (
                              <p className={CASHBACK_READONLY_VALUE}>
                                {commissionStore != null
                                  ? formatPercentAmount(commissionStore)
                                  : "—"}
                              </p>
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="min-w-0">
                          {editingCashback ? (
                            <Input
                              type="text"
                              inputMode="decimal"
                              name="commission_store"
                              value={commissionManualShown}
                              onChange={(e) => {
                                const v = e.target.value;
                                if (
                                  v.trim() !== "" &&
                                  !/^\d*\.?\d{0,2}$/.test(v.trim())
                                ) {
                                  return;
                                }
                                setCommissionManualText(v);
                                if (v.trim() === "" || v.endsWith(".")) {
                                  setForm((prev) => ({
                                    ...prev,
                                    commission_store:
                                      v.trim() === ""
                                        ? null
                                        : prev.commission_store,
                                  }));
                                  return;
                                }
                                const n = Number(v);
                                setForm((prev) => ({
                                  ...prev,
                                  commission_store: Number.isFinite(n)
                                    ? Number(n.toFixed(2))
                                    : null,
                                }));
                              }}
                              disabled={isLoading || commissionLockedToRows}
                              placeholder="e.g. 0.29"
                            />
                          ) : (
                            <p className={CASHBACK_READONLY_VALUE}>
                              {commissionStore != null
                                ? formatPercentAmount(commissionStore)
                                : "—"}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                    {commissionLockedToRows ? (
                      <p className="text-theme-xs mt-1.5 text-gray-500 dark:text-gray-400">
                        Auto-filled from the highest product-type cashback
                        {highestRowCashback != null
                          ? ` (${highestRowCashback}%)`
                          : ""}
                        .{savedCommissionNotice} Turn on “All product types” to
                        set a single rate.
                      </p>
                    ) : null}
                  </div>
                  <div>
                    <FieldLabel
                      label="Max cap"
                      description={`The most a customer can earn from one purchase, after the ${feePercent}% fee.`}
                    />
                    {editingCashback ? (
                      <div className="flex items-start gap-3">
                        <Switch
                          label=""
                          ariaLabel="Max cap"
                          checked={maxCapOn}
                          onChange={(on) => {
                            setMaxCapOn(on);
                            if (!on) setMaxCapText("");
                          }}
                          disabled={isLoading}
                        />
                        <div className="min-w-0 flex-1">
                          {maxCapOn ? (
                            <>
                              <div className="flex flex-wrap gap-2">
                                <div className="w-[220px] max-w-full">
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    name="max_cap"
                                    ariaLabel="Max cap amount"
                                    value={maxCapText}
                                    onChange={(e) => {
                                      // Digits and one dot: up to 7 digits and 2
                                      // decimals. A comma is shown as typed and
                                      // refused on Save.
                                      const next = takeMaxCapTyped(
                                        maxCapText,
                                        e.target.value.trim(),
                                      );
                                      setMaxCapText(next);
                                    }}
                                    disabled={isLoading}
                                  />
                                </div>
                                <CapCurrencyBox
                                  currency={capCurrency}
                                  testId="offer-max-cap-currency"
                                />
                              </div>
                              {maxCapHasComma(maxCapText) ? (
                                <p className="text-head-sm mt-1.5 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                                  {MAX_CAP_USE_DOT_MESSAGE}
                                </p>
                              ) : null}
                              <CapCurrencyRule />
                              {capsTypedElsewhere ? (
                                <p className="text-head-sm-desc mt-1.5 text-gray-600 dark:text-gray-400">
                                  {capsTypedElsewhere}
                                </p>
                              ) : null}
                            </>
                          ) : (
                            <p className="text-head-sm mt-2 text-gray-600 dark:text-gray-400">
                              {MAX_CAP_OFF_COPY}
                            </p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className={CASHBACK_READONLY_VALUE}>
                        {form.max_cap != null && form.max_cap > 0
                          ? `${form.max_cap} ${savedCapCurrency}`
                          : MAX_CAP_OFF_COPY}
                      </p>
                    )}
                  </div>
                  <div>
                    <FieldLabel
                      label="Competitor rates"
                      description="Customer-facing net % on Shopback for GoGoCompare. Shop Now still mints GoGoCash only. Date is YYYY-MM-DD."
                    />
                    {(() => {
                      const shopback = shopbackRateFromList(
                        form.competitor_rates,
                      );
                      return (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="min-w-0">
                            <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                              Shopback net %
                            </p>
                            {editingCashback ? (
                              <Input
                                type="text"
                                inputMode="decimal"
                                name="competitor_shopback_percent"
                                ariaLabel="Shopback net percent"
                                value={shopbackPercentDraft}
                                onChange={(e) =>
                                  setShopbackPercentDraft(e.target.value)
                                }
                                placeholder="e.g. 8"
                              />
                            ) : (
                              <p className={CASHBACK_READONLY_VALUE}>
                                {shopback != null
                                  ? `${shopback.net_rate_percent}%`
                                  : "—"}
                              </p>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                              As of
                            </p>
                            {editingCashback ? (
                              <DatePicker
                                id="competitor-shopback-as-of"
                                name="competitor_shopback_as_of"
                                ariaLabel="Shopback rate as-of date"
                                value={shopbackAsOfDraft}
                                clearable
                                onValueChange={setShopbackAsOfDraft}
                              />
                            ) : (
                              <p className={CASHBACK_READONLY_VALUE}>
                                {shopback?.as_of || "—"}
                              </p>
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                              Caveat
                            </p>
                            {editingCashback ? (
                              <select
                                name="competitor_shopback_caveat"
                                aria-label="Shopback rate caveat"
                                className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                                value={shopbackCaveatDraft}
                                onChange={(e) =>
                                  setShopbackCaveatDraft(
                                    e.target.value as OfferCompetitorCaveat,
                                  )
                                }
                              >
                                {(
                                  Object.keys(
                                    SHOPBACK_CAVEAT_LABELS,
                                  ) as OfferCompetitorCaveat[]
                                ).map((key) => (
                                  <option key={key} value={key}>
                                    {SHOPBACK_CAVEAT_LABELS[key]}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <p className={CASHBACK_READONLY_VALUE}>
                                {shopback
                                  ? SHOPBACK_CAVEAT_LABELS[shopback.caveat]
                                  : "—"}
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                  {form.commission_entry_mode === "auto" ? (
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Partner rates on file:{" "}
                        <span className="font-medium text-gray-700 dark:text-gray-300">
                          {formatPartnerRatesMinMax(offer)}
                        </span>
                      </p>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* Product Type — hidden while "All product types" is on (one rate/link for all lines) */}
              {!form.all_product_types && (
                <section
                  id="offer-section-product"
                  className={`space-y-4 ${OFFER_FORM_SECTION_SCROLL_CLASS}`}
                >
                  {/* 1. Title · 2. Subtitle · 3. Add (blue outline secondary) */}
                  <div className="space-y-0.5">
                    <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                      Product Type
                    </h4>
                    <p className="text-xs leading-relaxed text-gray-500 dark:text-gray-400">
                      Set up a product type below, then{" "}
                      <span className="font-medium">Add</span> it. Added lines
                      persist with{" "}
                      <span className="font-medium">Save changes</span> at the
                      top of this section.
                    </p>
                  </div>
                  {editingCashback ? (
                    <div className="flex flex-col gap-4 rounded-xl border border-gray-300 bg-white p-4 dark:border-gray-600 dark:bg-gray-900">
                      {/* Insert mode: a product type, or a tagline (group heading) */}
                      <div className="flex flex-wrap items-center gap-3">
                        <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                          Insert :
                        </span>
                        <button
                          type="button"
                          onClick={() => setInsertMode("product")}
                          disabled={isLoading || editingProductIndex !== null}
                          aria-pressed={insertMode === "product"}
                          className={`${
                            insertMode === "product"
                              ? COMMISSION_MODE_TOGGLE_ACTIVE
                              : COMMISSION_MODE_TOGGLE_INACTIVE
                          } touch-manipulation`}
                        >
                          Product type
                        </button>
                        <button
                          type="button"
                          onClick={() => setInsertMode("tagline")}
                          disabled={isLoading || editingProductIndex !== null}
                          aria-pressed={insertMode === "tagline"}
                          className={`${
                            insertMode === "tagline"
                              ? COMMISSION_MODE_TOGGLE_ACTIVE
                              : COMMISSION_MODE_TOGGLE_INACTIVE
                          } touch-manipulation`}
                        >
                          Tagline
                        </button>
                      </div>
                      {insertMode === "product" ? (
                        <>
                          {/* 1st line: product type name (full width) */}
                          <div>
                            <label
                              htmlFor="offer-pt-draft-name"
                              className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                            >
                              Product type name
                            </label>
                            <Input
                              id="offer-pt-draft-name"
                              type="text"
                              placeholder="e.g. Electronics"
                              value={productTypeDraft.name}
                              onChange={(e) =>
                                setProductTypeDraft((d) => ({
                                  ...d,
                                  name: e.target.value,
                                }))
                              }
                              disabled={isLoading}
                              autoComplete="off"
                              className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="offer-pt-draft-description"
                              className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                            >
                              Product description
                            </label>
                            <Input
                              id="offer-pt-draft-description"
                              type="text"
                              placeholder="e.g. Phones, laptops & accessories"
                              value={productTypeDraft.description}
                              onChange={(e) =>
                                setProductTypeDraft((d) => ({
                                  ...d,
                                  description: e.target.value,
                                }))
                              }
                              disabled={isLoading}
                              autoComplete="off"
                              className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                            />
                          </div>

                          {/* 2nd line: "Pay in :" toggle group + inputs group (24px between the two groups) */}
                          <div className="flex flex-wrap items-center gap-6">
                            {/* Pay-in toggle group — wrapped for selection (no visual change) */}
                            <div className="flex flex-wrap items-center gap-3">
                              <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                Pay in :
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setProductTypeDraft((d) => ({
                                    ...d,
                                    pay_in: "cashback",
                                  }))
                                }
                                disabled={isLoading}
                                aria-pressed={
                                  productTypeDraft.pay_in === "cashback"
                                }
                                className={`${
                                  productTypeDraft.pay_in === "cashback"
                                    ? COMMISSION_MODE_TOGGLE_ACTIVE
                                    : COMMISSION_MODE_TOGGLE_INACTIVE
                                } touch-manipulation`}
                              >
                                Cashback %
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setProductTypeDraft((d) => ({
                                    ...d,
                                    pay_in: "cash",
                                  }))
                                }
                                disabled={isLoading}
                                aria-pressed={
                                  productTypeDraft.pay_in === "cash"
                                }
                                className={`${
                                  productTypeDraft.pay_in === "cash"
                                    ? COMMISSION_MODE_TOGGLE_ACTIVE
                                    : COMMISSION_MODE_TOGGLE_INACTIVE
                                } touch-manipulation`}
                              >
                                Cash
                              </button>
                            </div>
                            {/* inputs group — fills the leftover row space; the two inputs split it */}
                            <div className="flex flex-1 items-center gap-3">
                              {productTypeDraft.pay_in === "cashback" ? (
                                <>
                                  <div className="min-w-0 flex-1">
                                    <Input
                                      id="offer-pt-draft-raw"
                                      type="text"
                                      placeholder="Raw %"
                                      ariaLabel="Raw %"
                                      title="Raw %"
                                      value={productTypeDraft.commission_raw}
                                      onChange={(e) =>
                                        setProductTypeDraft((d) => ({
                                          ...d,
                                          commission_raw: e.target.value,
                                        }))
                                      }
                                      disabled={isLoading}
                                      autoComplete="off"
                                      className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                    />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <Input
                                      id="offer-pt-draft-net"
                                      type="text"
                                      placeholder={`% after ${feePercent}% fee`}
                                      ariaLabel={`% after ${feePercent}% fee`}
                                      title={`% after ${feePercent}% fee`}
                                      value={netCommissionFromRaw(
                                        productTypeDraft.commission_raw,
                                        feePercent,
                                      )}
                                      disabled
                                      className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                    />
                                  </div>
                                </>
                              ) : (
                                <>
                                  <div className="min-w-0 flex-1">
                                    <Input
                                      id="offer-pt-draft-amount"
                                      type="text"
                                      placeholder={cashMemberAmountLabel(
                                        feePercent,
                                      )}
                                      ariaLabel={cashMemberAmountLabel(
                                        feePercent,
                                      )}
                                      title={cashMemberAmountLabel(feePercent)}
                                      value={productTypeDraft.amount}
                                      onChange={(e) =>
                                        setProductTypeDraft((d) => ({
                                          ...d,
                                          amount: e.target.value,
                                        }))
                                      }
                                      disabled={isLoading}
                                      autoComplete="off"
                                      className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                    />
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <select
                                      id="offer-pt-draft-currency"
                                      value={productTypeDraft.currency}
                                      onChange={(e) =>
                                        setProductTypeDraft((d) => ({
                                          ...d,
                                          currency: e.target.value,
                                        }))
                                      }
                                      disabled={isLoading}
                                      aria-label="Currency"
                                      title="Currency"
                                      className="focus:border-brand-300 focus:ring-brand-500/10 h-11 w-full rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-800 focus:ring-3 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                                    >
                                      <option value="THB">THB</option>
                                      <option value="USD">USD</option>
                                    </select>
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                          {productTypeDraft.pay_in === "cash" ? (
                            <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                              {cashMemberAmountHint(feePercent)}
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <div>
                          <label
                            htmlFor="offer-pt-draft-tagline"
                            className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                          >
                            Tagline (group heading)
                          </label>
                          <Input
                            id="offer-pt-draft-tagline"
                            type="text"
                            placeholder="e.g. Cashback list that excludes China & Japan"
                            value={productTypeDraft.name}
                            onChange={(e) =>
                              setProductTypeDraft((d) => ({
                                ...d,
                                name: e.target.value,
                              }))
                            }
                            disabled={isLoading}
                            autoComplete="off"
                            className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                          />
                        </div>
                      )}

                      {/* 3rd line: Cancel / Add|Update (bottom right) */}
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={cancelProductTypeDraft}
                          disabled={isLoading}
                          className={`${SUPPORT_BUTTON_DEFAULT_CLASS} touch-manipulation`}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={addProductTypeDraft}
                          disabled={
                            isLoading || productTypeDraft.name.trim() === ""
                          }
                          className={`${SUPPORT_BUTTON_BLUE_CLASS} touch-manipulation`}
                        >
                          {editingProductIndex !== null
                            ? "Update"
                            : insertMode === "tagline"
                              ? "Add tagline"
                              : "Add"}
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <ProductTypeTable
                    title="Added product type list"
                    rows={form.product_types ?? []}
                    editingIndex={editingProductIndex}
                    disabled={isLoading}
                    onReorder={reorderProductTypeRow}
                    onEdit={editProductTypeRow}
                    onDelete={deleteProductTypeRow}
                  />
                </section>
              )}
            </fieldset>
          </section>
        </div>

        {/* Upsize event — its own section, separate from Cashback Management */}
        <section
          id="offer-section-upsize"
          className={sectionSurface(
            `border-brand-200/80 bg-brand-50/50 dark:border-brand-800/60 dark:bg-brand-950/25 relative rounded-xl border border-dashed p-4 ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
            pageLayout,
            "tinted",
          )}
        >
          {/* Section actions — Edit unlocks; Save persists via PATCH (#471). */}
          <div className="absolute top-4 right-4 z-10">
            {!editingUpsize ? (
              canEditUpsize ? (
                <div className="flex flex-wrap items-center gap-2">
                  {upsizeEndedReadOnly ? (
                    <button
                      type="button"
                      onClick={() => void removeEndedUpsize()}
                      disabled={savingUpsize || !offer}
                      className={CANCEL_ACTION_CLASS}
                    >
                      {savingUpsize ? "Removing…" : "Remove upsize"}
                    </button>
                  ) : null}
                  <SecondaryButton onClick={beginEditUpsize} disabled={!offer}>
                    Edit
                  </SecondaryButton>
                </div>
              ) : null
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={cancelEditUpsize}
                  disabled={savingUpsize}
                  className={CANCEL_ACTION_CLASS}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void saveUpsizeEdit()}
                  disabled={savingUpsize || !upsizeDirty}
                  className={SAVE_ACTION_CLASS}
                >
                  {savingUpsize
                    ? "Saving…"
                    : upsizeDirty
                      ? "Save changes"
                      : "No changes"}
                </button>
              </div>
            )}
          </div>
          <fieldset
            key={upsizeEditKey}
            disabled={!editingUpsize || isLoading || savingUpsize}
            className="min-w-0"
          >
            <div>
              <div className="space-y-5">
                <div className="space-y-2">
                  <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                    Upsize event
                  </h4>
                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    Special-period promotion — temporarily overrides the default
                    cashback above with a higher commission and max cap for a
                    set window.
                  </p>
                  {upsizeSaveError ? (
                    <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
                      {upsizeSaveError}
                    </p>
                  ) : null}
                  {/* #468 — saved read-only: only the added lines / rate summary */}
                  {upsizeEndedReadOnly ? (
                    <p className="text-head-md-desc mt-3 rounded-xl border border-gray-300 bg-white/70 p-4 font-medium text-gray-800 dark:border-gray-600 dark:bg-white/[0.03] dark:text-gray-300">
                      Ended on {formatDate(form.upsize_end_date ?? "")}
                      {form.upsize_end_time ? ` ${form.upsize_end_time}` : ""}.
                      Members no longer see this upsize.
                    </p>
                  ) : upsizeSavedReadOnly ? (
                    !form.upsize_all_product_types ? (
                      <div className="mt-3">
                        <ProductTypeTable
                          title="Added upsize lines"
                          rows={form.upsize_product_types ?? []}
                          editingIndex={null}
                          disabled
                          onReorder={() => undefined}
                          onEdit={() => undefined}
                          onDelete={() => undefined}
                        />
                      </div>
                    ) : (
                      <div className="mt-3 space-y-2 rounded-xl border border-gray-300 bg-white/70 p-4 dark:border-gray-600 dark:bg-white/[0.03]">
                        <p className={CASHBACK_READONLY_VALUE}>
                          Upsize commission:{" "}
                          {form.upsize_special_commission != null
                            ? `${form.upsize_special_commission}%`
                            : "—"}
                        </p>
                        <p className={CASHBACK_READONLY_VALUE}>
                          Max cap:{" "}
                          {formatUpsizeMaxCap(
                            form.upsize_max_cap,
                            savedCapCurrency,
                          )}
                        </p>
                        <p className={CASHBACK_READONLY_VALUE}>
                          Period:{" "}
                          {formatUpsizePeriod(
                            form.upsize_start_date,
                            form.upsize_start_time,
                            form.upsize_end_date,
                            form.upsize_end_time,
                          )}
                        </p>
                      </div>
                    )
                  ) : (
                    <>
                      <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-[auto_1fr] sm:items-center sm:gap-14">
                        <PrimaryButton
                          variant={upsizeLaunched ? "blue" : "default"}
                          onClick={() => {
                            const next = !upsizeLaunched;
                            setUpsizeLaunched(next);
                            if (next)
                              setForm((prev) => ({
                                ...prev,
                                upsize_all_product_types: true,
                              }));
                          }}
                        >
                          Launch Upsize Event
                        </PrimaryButton>
                        {upsizeLaunched ? (
                          <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                            <Switch
                              key={`${form.id}-upsize-all-product-types`}
                              label=""
                              onChange={(e) =>
                                setForm({
                                  ...form,
                                  upsize_all_product_types: e,
                                })
                              }
                              defaultChecked={form.upsize_all_product_types}
                              disabled={isLoading || !editingUpsize}
                            />
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                                All product types
                              </p>
                              <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                                Apply this upsize to all products with one rate.
                                Turn off to set per-product-type upsize lines.
                              </p>
                            </div>
                          </div>
                        ) : null}
                      </div>
                      {upsizeLaunched ? (
                        <>
                          <div className="mt-3">
                            <p className="mb-1.5 text-sm font-medium text-gray-800 dark:text-gray-200">
                              Upsize period
                            </p>
                            {editingUpsize ? (
                              <div className="flex flex-wrap items-center gap-3">
                                <div className="flex flex-1 items-center gap-2">
                                  <div className="min-w-0 flex-1">
                                    <DatePicker
                                      id="offer-upsize-start"
                                      placeholder="Start Date"
                                      ariaLabel="Start Date"
                                      name="upsize_start_date"
                                      clearable
                                      minDate={upsizeDateLimits.startMinDate}
                                      onValueChange={(next) =>
                                        setForm((prev) =>
                                          withUpsizeStartDate(prev, next),
                                        )
                                      }
                                      value={form.upsize_start_date ?? ""}
                                      defaultDate={form.upsize_start_date ?? ""}
                                      disabled={isLoading}
                                    />
                                  </div>
                                  <TimeFieldHM
                                    ariaLabel="Start time"
                                    value={form.upsize_start_time ?? ""}
                                    onChange={(next) =>
                                      setForm({
                                        ...form,
                                        upsize_start_time: next || null,
                                      })
                                    }
                                    disabled={isLoading}
                                  />
                                </div>
                                <span className="text-sm text-gray-500 dark:text-gray-400">
                                  to
                                </span>
                                <div className="flex flex-1 items-center gap-2">
                                  <div className="min-w-0 flex-1">
                                    <DatePicker
                                      id="offer-upsize-end"
                                      placeholder="End Date"
                                      ariaLabel="End Date"
                                      name="upsize_end_date"
                                      clearable
                                      minDate={upsizeDateLimits.endMinDate}
                                      onValueChange={(next) =>
                                        setForm((prev) => ({
                                          ...prev,
                                          upsize_end_date: next || null,
                                        }))
                                      }
                                      value={form.upsize_end_date ?? ""}
                                      defaultDate={form.upsize_end_date ?? ""}
                                      disabled={isLoading}
                                    />
                                  </div>
                                  <TimeFieldHM
                                    ariaLabel="End time"
                                    value={form.upsize_end_time ?? ""}
                                    onChange={(next) =>
                                      setForm({
                                        ...form,
                                        upsize_end_time: next || null,
                                      })
                                    }
                                    disabled={isLoading}
                                  />
                                </div>
                              </div>
                            ) : (
                              <p className={CASHBACK_READONLY_VALUE}>
                                {formatUpsizePeriod(
                                  form.upsize_start_date,
                                  form.upsize_start_time,
                                  form.upsize_end_date,
                                  form.upsize_end_time,
                                )}
                              </p>
                            )}
                          </div>
                          <div className="mt-3 flex flex-col gap-4 rounded-xl border border-gray-300 bg-gray-50/50 p-4 dark:border-gray-600 dark:bg-white/[0.02]">
                            {!form.upsize_all_product_types ? (
                              <>
                                <ul className="space-y-4">
                                  {[upsizeDraft].map((row, i) => {
                                    const baseId = `offer-upsize-draft-${form.id || "new"}-${i}`;
                                    return (
                                      <li
                                        key={i}
                                        className="flex flex-col gap-4 [&:not(:first-child)]:border-t [&:not(:first-child)]:border-gray-200 [&:not(:first-child)]:pt-4 dark:[&:not(:first-child)]:border-gray-700"
                                      >
                                        <div className="flex flex-wrap items-center gap-3">
                                          <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                            Insert :
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              updateUpsizeDraft({
                                                is_tagline: false,
                                              })
                                            }
                                            disabled={isLoading}
                                            aria-pressed={!row.is_tagline}
                                            className={`${
                                              !row.is_tagline
                                                ? COMMISSION_MODE_TOGGLE_ACTIVE
                                                : COMMISSION_MODE_TOGGLE_INACTIVE
                                            } touch-manipulation`}
                                          >
                                            Product type
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              updateUpsizeDraft({
                                                is_tagline: true,
                                              })
                                            }
                                            disabled={isLoading}
                                            aria-pressed={!!row.is_tagline}
                                            className={`${
                                              row.is_tagline
                                                ? COMMISSION_MODE_TOGGLE_ACTIVE
                                                : COMMISSION_MODE_TOGGLE_INACTIVE
                                            } touch-manipulation`}
                                          >
                                            Tagline
                                          </button>
                                        </div>
                                        {row.is_tagline ? (
                                          <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:gap-3">
                                            <div className="min-w-0 flex-1">
                                              <label
                                                htmlFor={`${baseId}-tagline`}
                                                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                                              >
                                                Tagline (group heading)
                                              </label>
                                              <Input
                                                id={`${baseId}-tagline`}
                                                type="text"
                                                placeholder="e.g. Cashback list that excludes China & Japan"
                                                ariaLabel="Upsize tagline group heading"
                                                value={row.name}
                                                onChange={(e) =>
                                                  updateUpsizeDraft({
                                                    name: e.target.value,
                                                  })
                                                }
                                                disabled={isLoading}
                                                autoComplete="off"
                                                className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                              />
                                            </div>
                                          </div>
                                        ) : (
                                          <>
                                            <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:gap-3">
                                              <div className="min-w-0 flex-1">
                                                <label
                                                  htmlFor={`${baseId}-name`}
                                                  className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                                                >
                                                  Product type name
                                                </label>
                                                <select
                                                  id={`${baseId}-name`}
                                                  className="shadow-theme-xs min-h-11 w-full min-w-0 touch-manipulation rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-base text-gray-900 sm:text-sm dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                                                  value={
                                                    row.is_others
                                                      ? "__others__"
                                                      : row.name
                                                  }
                                                  onChange={(e) =>
                                                    e.target.value ===
                                                    "__others__"
                                                      ? updateUpsizeDraft({
                                                          is_others: true,
                                                          name: "",
                                                          // No product type to supply a
                                                          // default description → force Re-write.
                                                          description_rewrite: true,
                                                        })
                                                      : updateUpsizeDraft({
                                                          is_others: false,
                                                          name: e.target.value,
                                                          description_rewrite: false,
                                                          description: "",
                                                        })
                                                  }
                                                  disabled={isLoading}
                                                >
                                                  <option value="">
                                                    Select product type…
                                                  </option>
                                                  {upsizeProductTypeNameOptions.map(
                                                    (name) => (
                                                      <option
                                                        key={name}
                                                        value={name}
                                                      >
                                                        {name}
                                                      </option>
                                                    ),
                                                  )}
                                                  {!row.is_others &&
                                                  row.name.trim() &&
                                                  !upsizeProductTypeNameOptions.includes(
                                                    row.name.trim(),
                                                  ) ? (
                                                    <option
                                                      value={row.name.trim()}
                                                    >
                                                      {row.name.trim()} (saved —
                                                      add under Product Type to
                                                      pick)
                                                    </option>
                                                  ) : null}
                                                  <option value="__others__">
                                                    Others (custom)
                                                  </option>
                                                </select>
                                                {!row.is_others &&
                                                upsizeProductTypeNameOptions.length ===
                                                  0 ? (
                                                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                                                    Add named lines under{" "}
                                                    <span className="font-medium">
                                                      Brand Info → Product Type
                                                    </span>{" "}
                                                    first, or turn off{" "}
                                                    <span className="font-medium">
                                                      all product types
                                                    </span>{" "}
                                                    if those rows are hidden.
                                                  </p>
                                                ) : null}
                                                {row.is_others ? (
                                                  <Input
                                                    type="text"
                                                    placeholder="e.g. Electronics"
                                                    ariaLabel="Custom product type name"
                                                    value={row.name}
                                                    onChange={(e) =>
                                                      updateUpsizeDraft({
                                                        name: e.target.value,
                                                      })
                                                    }
                                                    disabled={isLoading}
                                                    autoComplete="off"
                                                    className="mt-2 min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                                  />
                                                ) : null}
                                              </div>
                                            </div>
                                            <div>
                                              {/* #467 — off-by-default switch; hide input until on */}
                                              <div className="mb-1.5 flex flex-wrap items-center gap-3">
                                                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                                  Product description
                                                </span>
                                                <Switch
                                                  label=""
                                                  ariaLabel="Rewrite product description"
                                                  checked={
                                                    !!row.description_rewrite ||
                                                    !!row.is_others
                                                  }
                                                  onChange={(on) =>
                                                    updateUpsizeDraft({
                                                      description_rewrite: on,
                                                      description: on
                                                        ? row.description?.trim()
                                                          ? row.description
                                                          : (productTypeDescByName.get(
                                                              row.name.trim(),
                                                            ) ?? "")
                                                        : "",
                                                    })
                                                  }
                                                  disabled={
                                                    isLoading || !!row.is_others
                                                  }
                                                />
                                              </div>
                                              {row.description_rewrite ||
                                              row.is_others ? (
                                                <Input
                                                  type="text"
                                                  placeholder="Re-write the description for this promo"
                                                  ariaLabel={`Re-written description for ${row.name.trim()}`}
                                                  value={row.description ?? ""}
                                                  onChange={(e) =>
                                                    updateUpsizeDraft({
                                                      description:
                                                        e.target.value,
                                                    })
                                                  }
                                                  disabled={isLoading}
                                                  autoComplete="off"
                                                  className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                                />
                                              ) : null}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-6">
                                              <div className="flex flex-wrap items-center gap-3">
                                                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                                                  Pay in :
                                                </span>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    updateUpsizeDraft({
                                                      pay_in: "cashback",
                                                    })
                                                  }
                                                  disabled={isLoading}
                                                  aria-pressed={
                                                    (row.pay_in ??
                                                      "cashback") === "cashback"
                                                  }
                                                  className={`${
                                                    (row.pay_in ??
                                                      "cashback") === "cashback"
                                                      ? COMMISSION_MODE_TOGGLE_ACTIVE
                                                      : COMMISSION_MODE_TOGGLE_INACTIVE
                                                  } touch-manipulation`}
                                                >
                                                  Cashback %
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    updateUpsizeDraft({
                                                      pay_in: "cash",
                                                    })
                                                  }
                                                  disabled={isLoading}
                                                  aria-pressed={
                                                    row.pay_in === "cash"
                                                  }
                                                  className={`${
                                                    row.pay_in === "cash"
                                                      ? COMMISSION_MODE_TOGGLE_ACTIVE
                                                      : COMMISSION_MODE_TOGGLE_INACTIVE
                                                  } touch-manipulation`}
                                                >
                                                  Cash
                                                </button>
                                              </div>
                                              <div className="flex flex-1 items-center gap-3">
                                                {(row.pay_in ?? "cashback") ===
                                                "cashback" ? (
                                                  <>
                                                    <div className="min-w-0 flex-1">
                                                      <Input
                                                        type="text"
                                                        placeholder="Raw %"
                                                        ariaLabel={`Raw % for ${row.name.trim()}`}
                                                        value={
                                                          row.commission_raw ??
                                                          ""
                                                        }
                                                        onChange={(e) =>
                                                          updateUpsizeDraft({
                                                            commission_raw:
                                                              e.target.value,
                                                            commission_info:
                                                              netCommissionFromRaw(
                                                                e.target.value,
                                                                feePercent,
                                                              ),
                                                          })
                                                        }
                                                        disabled={isLoading}
                                                        autoComplete="off"
                                                        className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                                      />
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                      <Input
                                                        type="text"
                                                        placeholder={`% after ${feePercent}% fee`}
                                                        ariaLabel={`% after ${feePercent}% fee for ${row.name.trim()}`}
                                                        value={netCommissionFromRaw(
                                                          row.commission_raw ??
                                                            "",
                                                          feePercent,
                                                        )}
                                                        disabled
                                                        className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                                      />
                                                    </div>
                                                  </>
                                                ) : (
                                                  <>
                                                    <div className="min-w-0 flex-1">
                                                      <Input
                                                        type="text"
                                                        placeholder={cashMemberAmountLabel(
                                                          feePercent,
                                                        )}
                                                        ariaLabel={`${cashMemberAmountLabel(feePercent)} for ${row.name.trim()}`}
                                                        title={cashMemberAmountHint(
                                                          feePercent,
                                                        )}
                                                        value={
                                                          row.amount_text ??
                                                          (row.amount != null
                                                            ? String(row.amount)
                                                            : "")
                                                        }
                                                        onChange={(e) =>
                                                          updateUpsizeDraft({
                                                            amount_text:
                                                              e.target.value,
                                                            amount:
                                                              cashAmountFromText(
                                                                e.target.value,
                                                              ),
                                                          })
                                                        }
                                                        disabled={isLoading}
                                                        autoComplete="off"
                                                        className="min-h-11 w-full touch-manipulation !text-base sm:!text-sm"
                                                      />
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                      <select
                                                        value={
                                                          row.currency ?? "THB"
                                                        }
                                                        onChange={(e) =>
                                                          updateUpsizeDraft({
                                                            currency:
                                                              e.target.value,
                                                          })
                                                        }
                                                        disabled={isLoading}
                                                        aria-label={`Currency for ${row.name.trim()}`}
                                                        className="focus:border-brand-300 focus:ring-brand-500/10 h-11 w-full rounded-lg border border-gray-300 bg-white px-4 text-sm text-gray-800 focus:ring-3 disabled:cursor-not-allowed disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-white/90"
                                                      >
                                                        <option value="THB">
                                                          THB
                                                        </option>
                                                        <option value="USD">
                                                          USD
                                                        </option>
                                                      </select>
                                                    </div>
                                                  </>
                                                )}
                                              </div>
                                            </div>
                                            {row.pay_in === "cash" ? (
                                              <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
                                                {cashMemberAmountHint(
                                                  feePercent,
                                                )}
                                              </p>
                                            ) : null}
                                          </>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </>
                            ) : null}
                            {form.upsize_all_product_types ? (
                              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                                {form.upsize_all_product_types ? (
                                  <>
                                    <div className="sm:col-span-2">
                                      <FieldLabel
                                        label="Upsize commission (%)"
                                        description="Commission during the promo."
                                      />
                                      <div className="mb-2 flex flex-wrap gap-2">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setUpsizeCommissionMode("auto")
                                          }
                                          disabled={isLoading}
                                          aria-pressed={
                                            upsizeCommissionMode === "auto"
                                          }
                                          className={`${
                                            upsizeCommissionMode === "auto"
                                              ? COMMISSION_MODE_TOGGLE_ACTIVE
                                              : COMMISSION_MODE_TOGGLE_INACTIVE
                                          } touch-manipulation`}
                                        >
                                          {`Auto applying with ${feePercent}% fee`}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setUpsizeCommissionMode("manual")
                                          }
                                          disabled={isLoading}
                                          aria-pressed={
                                            upsizeCommissionMode === "manual"
                                          }
                                          className={`${
                                            upsizeCommissionMode === "manual"
                                              ? COMMISSION_MODE_TOGGLE_ACTIVE
                                              : COMMISSION_MODE_TOGGLE_INACTIVE
                                          } touch-manipulation`}
                                        >
                                          Manual
                                        </button>
                                      </div>
                                      <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2">
                                        {upsizeCommissionMode === "auto" ? (
                                          <>
                                            <div className="min-w-0">
                                              <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                                                Raw %
                                              </p>
                                              {editingUpsize ? (
                                                <Input
                                                  type="text"
                                                  name="upsize_commission_raw"
                                                  value={upsizeCommissionRaw}
                                                  onChange={(e) => {
                                                    const v = e.target.value;
                                                    setUpsizeCommissionRawEdited(
                                                      true,
                                                    );
                                                    setUpsizeCommissionRaw(v);
                                                    const n = Number(v);
                                                    setForm((prev) => ({
                                                      ...prev,
                                                      upsize_special_commission:
                                                        v.trim() === "" ||
                                                        Number.isNaN(n)
                                                          ? null
                                                          : applyPlatformFee(
                                                              n,
                                                              feePercent,
                                                            ),
                                                    }));
                                                  }}
                                                  disabled={isLoading}
                                                />
                                              ) : (
                                                <p
                                                  className={
                                                    CASHBACK_READONLY_VALUE
                                                  }
                                                >
                                                  {upsizeCommissionRaw.trim()
                                                    ? upsizeCommissionRaw
                                                    : "—"}
                                                </p>
                                              )}
                                            </div>
                                            <div className="min-w-0">
                                              <p className="mb-1 text-xs font-medium text-gray-600 dark:text-gray-400">
                                                % after {feePercent}% fee
                                              </p>
                                              {editingUpsize ? (
                                                <Input
                                                  type="text"
                                                  name="upsize_special_commission"
                                                  value={
                                                    form.upsize_special_commission ??
                                                    ""
                                                  }
                                                  disabled
                                                />
                                              ) : (
                                                <p
                                                  className={
                                                    CASHBACK_READONLY_VALUE
                                                  }
                                                >
                                                  {form.upsize_special_commission !=
                                                  null
                                                    ? form.upsize_special_commission
                                                    : "—"}
                                                </p>
                                              )}
                                            </div>
                                          </>
                                        ) : (
                                          <div className="min-w-0">
                                            {editingUpsize ? (
                                              <Input
                                                type="text"
                                                name="upsize_special_commission"
                                                value={
                                                  form.upsize_special_commission ??
                                                  ""
                                                }
                                                onChange={(e) => {
                                                  const v = e.target.value;
                                                  const n = Number(v);
                                                  setForm((prev) => ({
                                                    ...prev,
                                                    upsize_special_commission:
                                                      v.trim() === "" ||
                                                      !Number.isFinite(n)
                                                        ? null
                                                        : n,
                                                  }));
                                                }}
                                                disabled={isLoading}
                                              />
                                            ) : (
                                              <p
                                                className={
                                                  CASHBACK_READONLY_VALUE
                                                }
                                              >
                                                {form.upsize_special_commission !=
                                                null
                                                  ? form.upsize_special_commission
                                                  : "—"}
                                              </p>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                    <div className="sm:col-span-2">
                                      <FieldLabel
                                        label="Max cap for upsize"
                                        description={upsizeCapHelp}
                                      />
                                      {editingUpsize ? (
                                        <>
                                          <div className="flex flex-wrap gap-2">
                                            <div className="w-[220px] max-w-full">
                                              <Input
                                                type="number"
                                                name="upsize_max_cap"
                                                ariaLabel={`Max cap for upsize amount, in ${capCurrency}`}
                                                onChange={(e) =>
                                                  setForm({
                                                    ...form,
                                                    upsize_max_cap:
                                                      e.target.value === ""
                                                        ? null
                                                        : Number(
                                                            e.target.value,
                                                          ),
                                                  })
                                                }
                                                defaultValue={
                                                  form.upsize_max_cap ?? ""
                                                }
                                                disabled={isLoading}
                                              />
                                            </div>
                                            <CapCurrencyBox
                                              currency={capCurrency}
                                              testId="offer-upsize-max-cap-currency"
                                            />
                                          </div>
                                          <CapCurrencyRule />
                                        </>
                                      ) : (
                                        <p className={CASHBACK_READONLY_VALUE}>
                                          {form.upsize_max_cap != null
                                            ? formatUpsizeMaxCap(
                                                form.upsize_max_cap,
                                                capCurrency,
                                              )
                                            : "—"}
                                        </p>
                                      )}
                                    </div>
                                  </>
                                ) : null}
                              </div>
                            ) : null}
                            {!form.upsize_all_product_types ? (
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={cancelUpsizeDraft}
                                  disabled={isLoading}
                                  className={`${COMMISSION_MODE_TOGGLE_INACTIVE} touch-manipulation`}
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  onClick={addUpsizeDraft}
                                  disabled={
                                    isLoading || !upsizeDraft.name.trim()
                                  }
                                  className={`${COMMISSION_MODE_TOGGLE_ACTIVE} touch-manipulation`}
                                >
                                  {editingUpsizeIndex !== null
                                    ? "Update"
                                    : "Add"}
                                </button>
                              </div>
                            ) : null}
                          </div>
                          {!form.upsize_all_product_types ? (
                            <ProductTypeTable
                              title="Added upsize lines"
                              rows={form.upsize_product_types ?? []}
                              editingIndex={editingUpsizeIndex}
                              disabled={isLoading}
                              onReorder={reorderUpsizeRow}
                              onEdit={editUpsizeRow}
                              onDelete={deleteUpsizeRow}
                            />
                          ) : null}
                        </>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </div>
          </fieldset>
        </section>

        {/* Logos & media: on a brand's own page they are edited on its header. */}
        {!inBrand && !pageLayout ? (
          <section
            id="offer-section-media"
            className={sectionSurface(
              `space-y-4 rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
              pageLayout,
            )}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
                Logos & media
              </h4>
              {!editingMedia ? (
                canEdit ? (
                  <SecondaryButton onClick={beginEditMedia} disabled={!offer}>
                    Edit
                  </SecondaryButton>
                ) : null
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <SecondaryButton
                    onClick={cancelEditMedia}
                    disabled={savingMedia}
                  >
                    Cancel
                  </SecondaryButton>
                  <SecondaryButton
                    variant="blue"
                    onClick={() => void saveMediaEdit()}
                    disabled={savingMedia}
                  >
                    {savingMedia ? "Saving…" : "Save"}
                  </SecondaryButton>
                </div>
              )}
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {editingMedia
                ? "Upload a square logo for product/brand cards and a wide banner for the brand page hero."
                : "Current images. Click Edit to replace them."}
            </p>
            {mediaSaveError ? (
              <p
                role="alert"
                className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300"
              >
                {mediaSaveError}
              </p>
            ) : null}

            <div>
              <FieldLabel
                label="Logo"
                description="Square (1:1), minimum 144 × 144 px — shown on product/brand cards across the app."
              />
              <div className="flex flex-wrap items-start gap-4">
                {editingMedia && (
                  <div className="w-[320px] max-w-full shrink-0">
                    <Input
                      type="file"
                      name="logo_desktop"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        setMediaSaveError(null);
                        setForm((prev) => ({
                          ...prev,
                          logo_desktop: file,
                          logo_mobile: null,
                        }));
                      }}
                    />
                  </div>
                )}
                {(form.logo_desktop ||
                  resolveAdminSquareLogoUploadPath(openModal as Offer)) && (
                  <RemoteOrBlobImage
                    src={
                      logoDesktopUrl ??
                      pathImage(
                        resolveAdminSquareLogoUploadPath(openModal as Offer),
                      )
                    }
                    alt="Preview"
                    width={256}
                    height={256}
                    className="h-32 w-32 rounded-lg border border-gray-200 object-contain dark:border-gray-600"
                  />
                )}
              </div>
            </div>

            <div>
              <FieldLabel
                label="Banner"
                description="Wide 1,200 × 410 ratio — shown as the banner on the brand/shop detail page."
              />
              <div className="flex flex-wrap items-start gap-4">
                {editingMedia && (
                  <div className="w-[320px] max-w-full shrink-0">
                    <Input
                      type="file"
                      name="banner"
                      onChange={(e) => {
                        const file = e.target.files?.[0] || null;
                        setMediaSaveError(null);
                        setForm((prev) => ({
                          ...prev,
                          banner: file,
                          banner_mobile: null,
                          logo_circle: null,
                        }));
                      }}
                    />
                    <p className="mt-1.5 text-xs text-gray-500 dark:text-gray-400">
                      Requested size: 1,200 × 410 px (W × H).
                    </p>
                  </div>
                )}
                {(form.banner || persistedBannerPath) && (
                  <RemoteOrBlobImage
                    src={bannerUrl ?? pathImage(persistedBannerPath, "banner")}
                    alt="Preview"
                    width={1200}
                    height={410}
                    className="aspect-[1200/410] h-auto w-[250px] shrink-0 rounded-lg border border-gray-200 object-cover dark:border-gray-600"
                  />
                )}
              </div>
            </div>
          </section>
        ) : null}

        {/* Brand-level partner tracking (#1203/#1204) */}
        <div
          id="offer-section-tracking"
          className={sectionSurface(
            `relative rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
            pageLayout,
          )}
        >
          {/* Section actions — pinned top-right, out of normal flow (ignores auto layout) */}
          <div className="absolute top-4 right-4 z-10 sm:top-5 sm:right-5">
            {!editingTracking ? (
              canEdit ? (
                <SecondaryButton onClick={beginEditTracking} disabled={!offer}>
                  Edit
                </SecondaryButton>
              ) : null
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={cancelEditTracking}
                  disabled={savingTracking}
                  className={CANCEL_ACTION_CLASS}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void saveTrackingEdit()}
                  disabled={savingTracking}
                  className={SAVE_ACTION_CLASS}
                >
                  {savingTracking ? "Saving…" : "Save changes"}
                </button>
              </div>
            )}
          </div>
          <div>
            <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Info from partner
            </h4>
            <p className="mt-1 max-w-3xl text-sm leading-relaxed text-gray-500 dark:text-gray-400">
              Choose network and advertiser, then set the brand-level affiliate
              tracking URL. The GoGoCash app link regenerates from partner data
              on save. Product types only change cashback rates — not tracking
              URLs.
            </p>
          </div>
          {/*
            Sits directly under this card's heading, above the partner fields,
            because this card is exactly what makes an unmintable brand look
            correctly configured: the partner display fields are populated even
            when the row belongs to no partner network at all.
          */}
          <div className="mt-3">
            <MintabilityBadge mintability={offer?.mintability} />
          </div>
          {trackingSaveError && (
            <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {trackingSaveError}
            </p>
          )}
          {/* Commission info from partner — read-only partner/network feed (moved from the tags card) */}
          <div className="mt-5 border-y border-gray-200 py-5 dark:border-gray-800">
            <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
              Commission info from partner
            </h4>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Structured terms as supplied by the partner or affiliate network.
              This does not change when you edit “Commission (%)” or “Max cap”
              above — partner max cap is separate and read-only here.
            </p>
            <dl className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Tracking model
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {offer?.commission_tracking?.trim()
                    ? offer.commission_tracking
                    : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Min / Max
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {formatPartnerRatesMinMax(offer)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Max cap (partner)
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {formatPartnerMaxCap(offer)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Currency (partner)
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {offer?.currency?.trim() ? offer.currency : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Validation terms
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {typeof offer?.validation_terms === "number"
                    ? `${offer.validation_terms} days`
                    : "—"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                  Payment terms
                </dt>
                <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                  {typeof offer?.payment_terms === "number"
                    ? `${offer.payment_terms} days`
                    : "—"}
                </dd>
              </div>
            </dl>
            {Array.isArray(offer?.special_commissions) &&
            offer.special_commissions.length > 0 ? (
              <p className="mt-3 text-xs text-gray-600 dark:text-gray-400">
                <span className="font-medium text-gray-700 dark:text-gray-300">
                  Special commissions:{" "}
                </span>
                {offer.special_commissions.length} tier(s) — see partner portal
                for full rules.
              </p>
            ) : null}
          </div>

          {editingTracking ? (
            <>
              <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2 lg:gap-6">
                <div className="min-w-0">
                  <FieldLabel
                    label="Affiliate partner"
                    description="Network that supplies rates and tracking."
                  />
                  <select
                    id="offer-affiliate-network"
                    name="offer-affiliate-network"
                    className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                    value={form.affiliate_network_id}
                    onChange={(e) =>
                      setForm({ ...form, affiliate_network_id: e.target.value })
                    }
                    disabled={isLoading}
                  >
                    {affiliateSelectOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0">
                  <FieldLabel
                    label="Affiliate brand name"
                    description="Store on the network; sets store= in the tracking link."
                  />
                  {/* input+datalist rather than <select>: `store=` is written
                      through verbatim by buildSuggestedAppDeeplink and is not
                      validated by the API, so a brand-new network advertiser must
                      be enterable without a code change. The datalist still offers
                      the curated + in-use ids. */}
                  <input
                    id="offer-deeplink-advertiser"
                    name="offer-deeplink-advertiser"
                    list="offer-deeplink-advertiser-options"
                    className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                    value={form.deeplink_store_id}
                    placeholder="global"
                    onChange={(e) =>
                      setForm({ ...form, deeplink_store_id: e.target.value })
                    }
                    disabled={isLoading}
                    autoComplete="off"
                  />
                  <datalist id="offer-deeplink-advertiser-options">
                    {advertiserSelectOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label}
                      </option>
                    ))}
                  </datalist>
                </div>
              </div>
              <div className="mt-4 space-y-4">
                <div>
                  <FieldLabel
                    label="Affiliate tracking URL"
                    description="Paste the tracking deeplink from any partner — Involve (invl.me), AccessTrade (atth.me), Optimise, or any https link. The network is detected below; the GoGoCash app link regenerates from partner data on save (#518/#1203/#1331). Note: on a managed integration this is not the click-out destination — the network mints a fresh per-user link from the campaign's offer/merchant identity on every click, and this value is kept for reference. It is the live destination only on a manual pasted-link integration, which cannot mint cashback at all."
                  />
                  <Input
                    type="url"
                    name="offer_affiliate_tracking_url"
                    placeholder="https://…"
                    value={affiliateUrlDraft}
                    onChange={(e) =>
                      setAffiliateUrlOverride(
                        offer
                          ? { offerId: offer._id, value: e.target.value }
                          : null,
                      )
                    }
                    disabled={isLoading}
                    autoComplete="off"
                  />
                  {/* #1331 — inline partner detection so an admin can paste a
                      deeplink from any network and see it is valid + which
                      partner it maps to, and align the partner select in one
                      click when they differ. */}
                  <div aria-live="polite" className="mt-1.5 min-h-[1rem]">
                    {trackingUrlInfo.status === "invalid" && (
                      <p className="text-xs text-red-600 dark:text-red-400">
                        Enter a full link that starts with https:// (e.g.
                        https://invl.me/…).
                      </p>
                    )}
                    {trackingUrlInfo.status === "recognized" &&
                      trackingUrlInfo.networkId ===
                        form.affiliate_network_id && (
                        <p className="text-xs text-green-600 dark:text-green-400">
                          ✓ Recognized as {trackingUrlInfo.networkName}.
                        </p>
                      )}
                    {trackingUrlInfo.status === "recognized" &&
                      trackingUrlInfo.networkId !==
                        form.affiliate_network_id && (
                        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-600 dark:text-amber-400">
                          <span>
                            This looks like a {trackingUrlInfo.networkName}{" "}
                            link, but the partner is set to{" "}
                            {affiliateSelectOptions.find(
                              (o) => o.id === form.affiliate_network_id,
                            )?.label ?? "—"}
                            .
                          </span>
                          <button
                            type="button"
                            className="font-medium underline underline-offset-2 hover:no-underline"
                            onClick={() =>
                              setForm({
                                ...form,
                                affiliate_network_id: trackingUrlInfo.networkId,
                              })
                            }
                          >
                            Set partner to {trackingUrlInfo.networkName}
                          </button>
                        </p>
                      )}
                    {trackingUrlInfo.status === "unrecognized" && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Unrecognized host ({trackingUrlInfo.host}) — fine for a
                        new partner; just confirm the partner select above is
                        correct.
                      </p>
                    )}
                  </div>
                </div>
                <div>
                  <FieldLabel
                    label="Merchant website domains"
                    description="Reviewed advertiser hostnames only (no URLs), separated by commas. These authorize product redirects; they are never inferred from tracking or preview links. Required for Accesstrade product-level tracking."
                  />
                  <Input
                    type="text"
                    name="offer_merchant_domains"
                    placeholder="shopee.co.th, seller.shopee.co.th"
                    value={merchantDomainsDraft}
                    onChange={(e) =>
                      setMerchantDomainsOverride(
                        offer
                          ? { offerId: offer._id, value: e.target.value }
                          : null,
                      )
                    }
                    disabled={isLoading}
                    autoComplete="off"
                  />
                  {/* #1835 — the consequence, stated where the fix happens.
                      Measured 2026-08-15, no offer in production has reviewed
                      domains, so an operator arriving from the dashboard alert
                      lands here and needs to know what the empty field costs.

                      Two states, because a hint that keeps describing the SAVED
                      state while someone is mid-edit is just wrong: once the
                      draft diverges from what the server holds, say so instead
                      of asserting either condition. The predicate is the shared
                      one from offerDisplay so this and the row pill can never
                      disagree, and it is read from the loaded offer — never
                      re-derived from the draft string, which would need a copy
                      of the backend's hostname validator to be meaningful. */}
                  <div aria-live="polite" className="mt-1.5 min-h-[1rem]">
                    {merchantDomainsOverride !== null &&
                    merchantDomainsOverride.offerId === offer?._id ? (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Unsaved — the reviewed authority updates after you save.
                      </p>
                    ) : (
                      offerNeedsReviewedMerchantDomains(offer) && (
                        <p className="text-xs text-amber-600 dark:text-amber-400">
                          {offer?.source === "accesstrade"
                            ? "No reviewed domains. This source has no preview_url fallback, so every product-level redirect for this offer is rejected."
                            : "No reviewed domains. Product redirects fall back to preview_url as the only allowed host, so links to any other host are rejected."}
                        </p>
                      )
                    )}
                  </div>
                </div>
                {shopNowApplies && (
                  <div ref={shopNowFieldRef}>
                    <FieldLabel
                      label="Shop Now page (optional)"
                      description="Must be a page on the merchant's own website. Partner, share and short links are refused."
                    />
                    <Input
                      type="url"
                      id="offer-shop-now-url"
                      name="offer_shop_now_url"
                      ariaLabel="Shop Now page"
                      placeholder="https://…"
                      value={shopNowUrlDraft}
                      onChange={(e) => {
                        setShopNowUrlError(null);
                        setShopNowUrlOverride(
                          offer
                            ? { offerId: offer._id, value: e.target.value }
                            : null,
                        );
                      }}
                      error={Boolean(shopNowUrlError)}
                      hint={shopNowUrlError ?? undefined}
                      disabled={isLoading}
                      autoComplete="off"
                    />
                  </div>
                )}
                <div>
                  <FieldLabel
                    label="GoGoCash app tracking link"
                    description="Auto-generated from partner data (affiliate network, advertiser store, rate) on save — no manual entry."
                  />
                  <input
                    type="url"
                    name="offer_deeplink_preview"
                    value={partnerPreviewDeeplink}
                    readOnly
                    aria-label="GoGoCash app tracking link (auto-generated)"
                    className="shadow-theme-xs w-full rounded-lg border border-gray-300 bg-gray-50 px-3 py-2.5 text-sm break-all text-gray-700 read-only:cursor-default dark:border-gray-600 dark:bg-white/[0.02] dark:text-gray-200"
                    autoComplete="off"
                  />
                </div>
              </div>
            </>
          ) : (
            <div className="mt-5 space-y-4">
              <dl className="grid gap-4 sm:grid-cols-2">
                <div>
                  <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Affiliate partner
                  </dt>
                  <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                    {affiliateSelectOptions.find(
                      (o) => o.id === form.affiliate_network_id,
                    )?.label ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Affiliate brand name
                  </dt>
                  <dd className="mt-0.5 text-sm text-gray-900 dark:text-gray-100">
                    {advertiserSelectOptions.find(
                      (o) => o.id === form.deeplink_store_id,
                    )?.label ??
                      (form.deeplink_store_id.trim()
                        ? form.deeplink_store_id
                        : "—")}
                  </dd>
                </div>
              </dl>
              {/* #746 / #1204 — brand-level only: raw partner URL + generated
                  app link. Product-type rows never own their own tracking URL. */}
              <div className="space-y-4">
                <div>
                  <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Affiliate tracking URL
                  </p>
                  <div className="mt-0.5 flex items-start">
                    <p className="text-sm break-all text-gray-900 dark:text-gray-100">
                      {affiliateUrlDraft.trim() ? affiliateUrlDraft : "—"}
                    </p>
                    <CopyButton
                      value={affiliateUrlDraft}
                      title="Copy affiliate tracking URL"
                      iconClassName="h-3.5 w-3.5"
                    />
                  </div>
                </div>
                <div>
                  <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    Merchant website domains
                  </p>
                  <p className="mt-0.5 text-sm break-all text-gray-900 dark:text-gray-100">
                    {merchantDomainsDraft.trim() ? merchantDomainsDraft : "—"}
                  </p>
                </div>
                {shopNowApplies && (
                  <div>
                    <p className="text-head-sm-desc font-medium tracking-wide text-gray-600 uppercase dark:text-gray-400">
                      Shop Now page
                    </p>
                    <p className="text-head-sm mt-0.5 break-all text-gray-900 dark:text-white">
                      {shopNowUrlDraft.trim() ? shopNowUrlDraft : "—"}
                    </p>
                  </div>
                )}
                <div>
                  <p className="text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    GoGoCash app tracking link
                  </p>
                  <div className="mt-0.5 flex items-start">
                    <p className="text-sm break-all text-gray-900 dark:text-gray-100">
                      {offerDeeplinkDraft.trim() ? offerDeeplinkDraft : "—"}
                    </p>
                    <CopyButton
                      value={offerDeeplinkDraft}
                      title="Copy GoGoCash app tracking link"
                      iconClassName="h-3.5 w-3.5"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <div
          id="offer-section-tracking-period"
          className={sectionSurface(
            `relative rounded-xl border border-gray-200 bg-gray-50/50 p-4 sm:p-5 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
            pageLayout,
          )}
        >
          <div className="absolute top-4 right-4 z-10 sm:top-5 sm:right-5">
            {!editingTrackingPeriod ? (
              canEdit ? (
                <SecondaryButton
                  onClick={beginEditTrackingPeriod}
                  disabled={!offer}
                >
                  Edit
                </SecondaryButton>
              ) : null
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={cancelEditTrackingPeriod}
                  disabled={savingTrackingPeriod}
                  className={CANCEL_ACTION_CLASS}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void saveTrackingPeriodEdit()}
                  disabled={savingTrackingPeriod}
                  className={SAVE_ACTION_CLASS}
                >
                  {savingTrackingPeriod ? "Saving…" : "Save changes"}
                </button>
              </div>
            )}
          </div>
          <div>
            <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Cashback tracking period
            </h4>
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
          {trackingPeriodSaveError && (
            <p className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {trackingPeriodSaveError}
            </p>
          )}
          {(() => {
            const preview = resolveTrackingPeriodPreview(
              {
                tracking_period_mode: form.tracking_period_mode,
                tracking_mode: form.tracking_mode,
                confirm_mode: form.confirm_mode,
                tracking_days: form.tracking_days,
                confirm_days: form.confirm_days,
                validation_terms: offer?.validation_terms ?? null,
                // Drives the Confirm window. Omitting it was the bug: the
                // resolver and mirror both read payment_terms, but this call
                // site never passed it, so Confirm silently showed the 30-day
                // default while the partner block right above read 60.
                payment_terms: offer?.payment_terms ?? null,
                flow_type: form.flow_type,
                tracking_subtitle: form.tracking_subtitle,
                confirm_subtitle: form.confirm_subtitle,
              },
              offer?.tracking_period ?? null,
            );
            const sourceLabel =
              preview.source === "manual"
                ? "Manual — set for this brand"
                : preview.source === "partner"
                  ? "Auto — from partner validation and payment terms"
                  : "Auto — platform default (no partner terms on file)";
            return (
              <>
                <dl className="mt-4 grid gap-3 sm:grid-cols-3">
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
                <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                  {sourceLabel} · Partner reference:{" "}
                  {typeof offer?.validation_terms === "number" &&
                  offer.validation_terms > 0
                    ? `validation ${offer.validation_terms} days`
                    : "validation —"}
                  {typeof offer?.payment_terms === "number" &&
                  offer.payment_terms > 0
                    ? `, payment ${offer.payment_terms} days`
                    : ""}
                </p>
              </>
            );
          })()}
          {editingTrackingPeriod && (
            <div className="mt-4 space-y-4 border-t border-gray-200 pt-4 dark:border-gray-800">
              {/* One control per window. Each mirrors its own partner field in
                  Auto (Tracking <- validation terms, Confirm <- payment terms),
                  so pinning one leaves the other following the feed. Two-step
                  flow has a single visible window, so it shows one control. */}
              <div className="space-y-3">
                {form.flow_type === "three_step" ? (
                  <div>
                    <p className="mb-1.5 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                      Tracking window
                    </p>
                    <div className="flex flex-wrap gap-4">
                      <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                        <input
                          type="radio"
                          name="tracking_mode"
                          className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                          checked={form.tracking_mode === "auto"}
                          onChange={() =>
                            setForm((prev) => ({
                              ...prev,
                              tracking_mode: "auto",
                            }))
                          }
                        />
                        Auto — partner validation terms
                      </label>
                      <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                        <input
                          type="radio"
                          name="tracking_mode"
                          className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                          checked={form.tracking_mode === "manual"}
                          onChange={() =>
                            setForm((prev) => ({
                              ...prev,
                              tracking_mode: "manual",
                            }))
                          }
                        />
                        Manual
                      </label>
                    </div>
                  </div>
                ) : null}
                <div>
                  <p className="mb-1.5 text-xs font-medium tracking-wide text-gray-500 uppercase dark:text-gray-400">
                    {form.flow_type === "two_step"
                      ? "Tracking and confirm window"
                      : "Confirm window"}
                  </p>
                  <div className="flex flex-wrap gap-4">
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                      <input
                        type="radio"
                        name="confirm_mode"
                        className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                        checked={form.confirm_mode === "auto"}
                        onChange={() =>
                          setForm((prev) => ({ ...prev, confirm_mode: "auto" }))
                        }
                      />
                      Auto — partner payment terms
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-sm text-gray-700 dark:text-gray-200">
                      <input
                        type="radio"
                        name="confirm_mode"
                        className="text-brand-600 focus:ring-brand-500 h-4 w-4 border-gray-300 dark:border-gray-600 dark:bg-white/[0.03]"
                        checked={form.confirm_mode === "manual"}
                        onChange={() =>
                          setForm((prev) => ({
                            ...prev,
                            confirm_mode: "manual",
                          }))
                        }
                      />
                      Manual
                    </label>
                  </div>
                </div>
              </div>
              <Switch
                label="Combined 2-step flow (Tracking and confirm)"
                checked={form.flow_type === "two_step"}
                onChange={(checked) =>
                  setForm((prev) => ({
                    ...prev,
                    flow_type: checked ? "two_step" : "three_step",
                  }))
                }
              />
              <TrackingPeriodManualEditor
                trackingMode={form.tracking_mode}
                confirmMode={form.confirm_mode}
                flowType={form.flow_type}
                trackingDays={form.tracking_days}
                confirmDays={form.confirm_days}
                trackingSubtitle={form.tracking_subtitle}
                confirmSubtitle={form.confirm_subtitle}
                onTrackingDaysChange={(tracking_days) =>
                  setForm((prev) => ({ ...prev, tracking_days }))
                }
                onConfirmDaysChange={(confirm_days) =>
                  setForm((prev) => ({ ...prev, confirm_days }))
                }
                onTrackingSubtitleChange={(tracking_subtitle) =>
                  setForm((prev) => ({ ...prev, tracking_subtitle }))
                }
                onConfirmSubtitleChange={(confirm_subtitle) =>
                  setForm((prev) => ({ ...prev, confirm_subtitle }))
                }
              />
            </div>
          )}
        </div>

        {/* Policy (T&C source) — read-only by default; per-section Edit/Save. */}
        <section
          id="offer-section-policy"
          className={sectionSurface(
            `space-y-3 rounded-xl border border-gray-200 bg-gray-50/80 p-4 dark:border-gray-800 dark:bg-white/[0.02] ${OFFER_FORM_SECTION_SCROLL_CLASS}`,
            pageLayout,
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-white">
              Terms &amp; conditions (policy)
            </h4>
            {!editingPolicy ? (
              canEdit ? (
                <SecondaryButton onClick={beginEditPolicy} disabled={!offer}>
                  Edit
                </SecondaryButton>
              ) : null
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={cancelEditPolicy}
                  disabled={savingPolicy}
                  className={CANCEL_ACTION_CLASS}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void savePolicyEdit()}
                  disabled={savingPolicy}
                  className={SAVE_ACTION_CLASS}
                >
                  {savingPolicy ? "Saving…" : "Save changes"}
                </button>
              </div>
            )}
          </div>

          {policySaveError && (
            <p className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
              {policySaveError}
            </p>
          )}

          {!editingPolicy ? (
            <div className="space-y-3">
              <p className="text-sm text-gray-600 dark:text-gray-400">
                {form.policy_category_id === "custom"
                  ? "Custom T&Cs for specific shop"
                  : form.policy_category_id
                    ? (policyCategories.find(
                        (c) => c._id === form.policy_category_id,
                      )?.name ?? form.policy_category_id)
                    : `Automatic — follows the GoGoCash brand category (${gogocashPolicyCategoryName || "—"})`}
              </p>
              {policyPreviewBox("Terms & Conditions", policyPreviewText)}
              {form.note_to_user?.trim()
                ? policyPreviewBox(
                    "Note to users",
                    form.note_to_user,
                    "h-[88px]",
                  )
                : null}
            </div>
          ) : (
            <>
              <OfferPolicyModeSwitch
                aria-label="Policy authoring mode"
                templateLabel="Provided Template"
                customLabel="Custom Writing"
                mode={policyMode}
                onChange={changePolicyMode}
                disabled={savingPolicy}
              />

              {policyMode === "template" ? (
                <div className="space-y-3 border-t border-gray-200 pt-3 dark:border-gray-600">
                  <FieldLabel
                    label="Terms template"
                    description="Pick a configured category policy and review its editable preview."
                  />
                  <select
                    id="offer-policy-category"
                    className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
                    value={form.policy_category_id}
                    onChange={(e) =>
                      changeTemplatePolicyCategory(e.target.value)
                    }
                  >
                    <option value="">
                      Automatic — follows the GoGoCash brand category (
                      {gogocashPolicyCategoryName || "—"})
                    </option>
                    {policyCategories.map((cat) => {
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
                      No T&amp;C configured for this category yet — edit it
                      under Policy Management, or switch to Custom Writing.
                    </p>
                  ) : (
                    <div>
                      <FieldLabel
                        label="Template preview (editable)"
                        description="Left untouched on a brand with no text of its own, or saved as exactly the text the app shows for the category, the brand follows the category, later edits included. Otherwise this text is saved as the brand's own terms."
                      />
                      <TextArea
                        rows={12}
                        value={effectiveTemplateTerms}
                        onChange={changeActivePolicyTerms}
                        disabled={savingPolicy}
                        className="h-36 resize-none overflow-y-auto !text-xs !leading-relaxed !text-gray-700 placeholder:text-gray-400 dark:!text-gray-300"
                      />
                    </div>
                  )}
                </div>
              ) : (
                <div className="border-t border-gray-200 pt-3 dark:border-gray-600">
                  <FieldLabel
                    label="Custom terms"
                    description="Write the complete Terms & Conditions shown for this brand."
                  />
                  <TextArea
                    rows={12}
                    placeholder="Write the complete Terms & Conditions for this brand…"
                    value={form.custom_terms}
                    onChange={changeActivePolicyTerms}
                    disabled={savingPolicy}
                    className="h-36 resize-none overflow-y-auto !text-xs !leading-relaxed !text-gray-700 placeholder:text-gray-400 dark:!text-gray-300"
                  />
                </div>
              )}
              <div className="border-t border-gray-200 pt-3 dark:border-gray-600">
                <div className="flex min-w-0 items-start gap-3 sm:max-w-md">
                  <Switch
                    key={`${form.id}-policy-note`}
                    label=""
                    defaultChecked={showNoteToUser}
                    onChange={(on) => {
                      setShowNoteToUser(on);
                      if (!on)
                        setForm((prev) => ({ ...prev, note_to_user: "" }));
                    }}
                    disabled={savingPolicy}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-gray-800 dark:text-gray-200">
                      Add note to users
                    </p>
                    <p className="text-theme-xs text-gray-500 dark:text-gray-400">
                      Show a short message to customers alongside the T&amp;Cs
                      for this offer.
                    </p>
                  </div>
                </div>
                {showNoteToUser ? (
                  <TextArea
                    rows={3}
                    placeholder="e.g. Bonus cashback until 31 Dec · new users only"
                    value={form.note_to_user}
                    onChange={(v) => setForm({ ...form, note_to_user: v })}
                    disabled={savingPolicy}
                    className="mt-2 min-h-[5.5rem] resize-y !text-xs !leading-relaxed !text-gray-700 placeholder:text-gray-400 dark:!text-gray-300"
                  />
                ) : null}
              </div>
            </>
          )}
        </section>
      </>
    </OfferFullscreenCardShell>
  );
};

export default FormOffer;
