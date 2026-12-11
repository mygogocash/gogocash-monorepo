import { Link, useRouter } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check as CheckIcon,
  AlertCircle as CommissionRuleIcon,
  Calendar as ClaimWindowIcon,
  ChevronDown as ChevronDownIcon,
  Copy as CopyIcon,
  Clock3 as ReportDelayIcon,
  Hourglass as HourglassIcon,
  ImagePlus as ImageIcon,
  Plus as PlusIcon,
  Search as SearchIcon,
} from "@mobile/theme/icons";
import { Text, TextInput } from "@mobile/theme/AppText";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import type { LayoutRectangle } from "react-native";

import cashbackShortcutArt from "../../assets/shortcut-card-cashback.png";
import termsShortcutArt from "../../assets/shortcut-card-terms.png";
import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import { ShortcutCard } from "@mobile/components/ShortcutCard";
import {
  ListFilterBar,
  type ListFilterOption,
} from "@mobile/components/ListFilterBar";
import { ListPagination } from "@mobile/components/ListPagination";
import { StatusPill, type StatusPillTone } from "@mobile/components/StatusPill";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import {
  type CustomerMissingOrderClaim,
  formatMissingOrderStatus,
  formatMissingOrderApiError,
  formatMissingOrderSubmitError,
  formatMissingOrderEvidenceRejectionReason,
  isMissingOrderRepeatClaimError,
  listMissingOrders,
  MISSING_ORDER_STATUS_ANY,
  type MissingOrderEvidenceRejection,
  readMissingOrderEvidenceRejection,
  resolveMissingOrderHistoryQueryKey,
  readMissingOrderClaimId,
  submitMissingOrder,
  submitMissingOrderWithEvidence,
} from "@mobile/account/missingOrderResource";
import { isMissingOrderEvidenceUploadEnabled } from "@mobile/config/featureFlags";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import {
  sortClaimBrandOptionsLiveFirst,
  useClaimBrandOptions,
} from "@mobile/account/useClaimBrandOptions";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { isUserProfileResponse } from "@mobile/api/profileTypes";
import { ApiError } from "@mobile/api/client";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import {
  mobileSessionMatchesIdentity,
  resolveMobileSessionAccountScope,
  resolveMobileSessionIdentity,
} from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { getMobileEnv } from "@mobile/config/env";
import { earliestClaimablePurchaseDate } from "@mobile/lib/missingOrdersClaimWindow";
import { BirthDateField } from "@mobile/components/BirthDateField";
import { ContactSupportSection } from "@mobile/components/ContactSupportSection";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { CustomerFaqAccordion } from "@mobile/components/CustomerFaqAccordion";
import { MISSING_ORDER_EVIDENCE_MAX_FILES, cutMoney2 } from "@gogocash/contracts";
import { isDesignMixOn } from "@mobile/design/designMix";
import {
  ScreenStateScope,
  useScreenRef,
  useScreenState,
} from "@mobile/navigation/ScreenStateScope";
import { MissingClaimsWithChat } from "@mobile/screens/guide/missing/MissingClaimsWithChat";
import { MissingFillGuide } from "@mobile/screens/guide/missing/MissingFillGuide";
import type { MissingSection } from "@mobile/screens/guide/missing/MissingGuideParts";
import { MissingSentGuide, type MissingSentReceipt } from "@mobile/screens/guide/missing/MissingSentGuide";

import { useCopy } from "@mobile/i18n/useCopy";
import {
  MINIMUM_TAP_TARGET,
  TAP_TARGET_HIT_SLOP,
} from "@mobile/theme/tapTarget";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { usePullToRefresh } from "@mobile/hooks/usePullToRefresh";
import { useToast } from "@mobile/hooks/useToast";
import {
  learnCenterGuideLinks,
  mobileShellLayout,
  webMissingOrdersPage,
  webProfileHeroCard,
} from "@mobile/design/webDesignParity";
import { LearnCenterViewer } from "@mobile/components/LearnCenterViewer";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, shadows, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { goBackOr } from "@mobile/navigation/goBackOr";

type MissingOrdersSection = (typeof webMissingOrdersPage.sections)[number];
type MissingOrdersField = MissingOrdersSection["fields"][number];

// The validation message reuses the attachment field's own "Required — add at least 1
// image…" helper from the existing catalog data — no new visible string is introduced.
const attachmentField = webMissingOrdersPage.sections
  .flatMap((section): readonly MissingOrdersField[] => section.fields)
  .find((field) => field.icon === "image");
const attachmentRequiredMessage = attachmentField?.helper ?? "";
const MISSING_ORDER_REQUIRED_FIELDS_MESSAGE =
  "User ID, Brand, Order ID, Amount, and Purchase date are required.";
// The picked page says it in words a member can act on, in Thai too (owner, 2026-10-15).
const MISSING_GUIDE_REQUIRED_MESSAGE =
  "Fill in the store, order ID, amount and purchase date";

// #1434 — the middle entry is the retired "Your GoGoCash account" section. The
// descriptor stays in webDesignParity (shared, parallel-owned, and removing an
// array element would shift every index after it); the screen simply no longer
// renders it.
const [purchaseSection, , extraSection] = webMissingOrdersPage.sections;
// Owner, 13 Nov 2026: while the receipt box is hidden, the section note drops
// its "screenshots are required" line.
const extraSectionNoPhotos = { ...extraSection, help: "Add a note if you like." };

/*
 * The help topics this page shows as shortcut cards, with the owner's rendered artwork
 * (founder call 2026-08-14).
 *
 * Keyed by the catalog's own `icon` value rather than by array position: indexed art
 * silently pairs the wrong picture with the wrong topic the moment the catalog is
 * reordered, and nothing would fail.
 *
 * The catalog's third topic — "Contact Team Support" — is deliberately absent. It carried
 * the same artwork and the same meaning as `ContactSupportSection`, which sits a few rows
 * above on this page, so the two would have read as a mistake. The catalog keeps it (it is
 * the web page's data); this screen renders the two that are not support.
 */
const SHORTCUT_CARD_TOPICS = webMissingOrdersPage.quickCards.filter(
  (card) => card.icon !== "support",
);

const SHORTCUT_CARD_ART: Record<string, number> = {
  shopping: cashbackShortcutArt,
  terms: termsShortcutArt,
};

/**
 * Where each card goes. Two kinds of destination, because two kinds of content:
 *
 * - `SHORTCUT_CARD_GUIDE_LINKS` — public Learn Center articles, opened INSIDE the
 *   app by `LearnCenterViewer` (owner decision 2026-08-15) instead of dead-ending.
 * - `SHORTCUT_CARD_ROUTES` — real app screens, pushed as normal navigation. The
 *   terms card belongs here: the app serves the document the member actually
 *   accepted from the legal-documents API, which the public docs site does not.
 */
const SHORTCUT_CARD_GUIDE_LINKS: Record<string, string> = {
  shopping: learnCenterGuideLinks.shopping,
};

const SHORTCUT_CARD_ROUTES: Record<string, string> = {
  terms: "/terms-of-service",
};

// Preset stores for the "Store or marketplace" dropdown (web parity: a real <Select>).
const MISSING_ORDERS_SHOPS = [
  "Shopee",
  "Lazada",
  "TikTok Shop",
  "Banana IT",
  "Agoda",
  "Trip.com",
  "Traveloka",
  "Klook",
  "Other (enter brand name)",
] as const;

const MISSING_ORDERS_USER_ID = "mock-user-001";
// #1861: the cap is the shared evidence contract, not a screen-local literal —
// the API enforces the same value through its contract-parity spec, so the
// number the member is told is the number the server actually applies.
const MAX_MISSING_ORDER_IMAGES = MISSING_ORDER_EVIDENCE_MAX_FILES;

// `file` holds the picked File itself on web (#1861 slice 2) — it is what the
// upload path actually sends; the uri exists only to preview the thumbnail.
type MissingOrderImage = { id: string; name: string; uri: string; file?: Blob };

const MISSING_ORDER_EVIDENCE_INPUT_TEST_ID = "missing-order-evidence-input";

// Opens the device image picker (web parity: <input type="file" accept="image/*" multiple>).
// On web it uses a real hidden file input; on native (where this mock is not exercised) it
// registers a single placeholder so the required-attachment flow still works.
function pickMissingOrderImages(
  onPicked: (images: MissingOrderImage[]) => void,
): void {
  if (Platform.OS !== "web" || typeof document === "undefined") {
    onPicked([{ id: `mock-${Date.now()}`, name: "receipt.png", uri: "" }]);
    return;
  }
  // One input at a time: a member who opens the dialog twice without choosing
  // must not leave stale inputs behind.
  document
    .querySelector(`[data-testid="${MISSING_ORDER_EVIDENCE_INPUT_TEST_ID}"]`)
    ?.remove();
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.multiple = true;
  input.style.display = "none";
  input.setAttribute("data-testid", MISSING_ORDER_EVIDENCE_INPUT_TEST_ID);
  input.onchange = () => {
    // No cap here: the component's addImages owns the limit, and it is the one
    // place that can NAME the refusal. Slicing silently at the picker was #1861's
    // bug — a member who chose 8 images saw 5 render and no explanation.
    const picked = Array.from(input.files ?? []).map((file, index) => ({
      // The File itself rides along (#1861 slice 2): the evidence upload sends
      // these exact bytes; the object URL below is only the chip thumbnail.
      file,
      id: `${file.name}-${file.size}-${index}`,
      name: file.name,
      uri:
        typeof URL !== "undefined" && URL.createObjectURL
          ? URL.createObjectURL(file)
          : "",
    }));
    input.remove();
    if (picked.length > 0) onPicked(picked);
  };
  // Parked in the DOM (hidden) rather than detached: some browsers ignore
  // .click() on a detached input, and the render suite drives it directly.
  document.body.appendChild(input);
  input.click();
}

/**
 * Claim statuses onto the shared status tag's tones (founder call 2026-08-14).
 *
 * Mapped by MEANING, and typed as a total Record so a new claim status fails the typecheck
 * here rather than rendering an unstyled tag. Before this every status rendered the same
 * green, which left an approved claim and a rejected one indistinguishable at a glance.
 */
const MISSING_ORDER_STATUS_TONE: Record<
  CustomerMissingOrderClaim["status"],
  StatusPillTone
> = {
  pending: "pending",
  // #3115: Reviewing is still waiting for the partner's answer, so same tone.
  under_review: "pending",
  approved: "success",
  rejected: "failed",
};

/** The page's two sub-sections. */
type MissingOrdersSectionId = "create" | "review";

/*
 * Foldable plan, slice 1.4: the picked phone page draws the claim form at the root
 * and the wide page draws it inside the Profile frame, so crossing the desktop line
 * (a tablet turned sideways, a window resize) remounts the form. The scope keeps the
 * claim being typed, its receipts and its in-flight state while the screen is open,
 * so the typed claim survives and a claim still sending keeps the next submit locked.
 *
 * A draft belongs to the account that typed it. The scope is keyed by the signed-in
 * account (the same scope the account data caches use), so another account signing in
 * while the screen stays open starts from a fresh scope: no old draft or receipts, and
 * the form's owner is the new account. A token refresh keeps the same account scope.
 * The app's account boundary (#1302, AppProviders) also remounts the screen when
 * another account signs in or the member signs out, so no draft outlives its account:
 * an account that signs back in starts an empty, open form, and a claim it left
 * sending settles into the form it was sent from, which is no longer shown.
 */
export function CustomerMissingOrdersScreen() {
  const accountScope =
    resolveMobileSessionAccountScope(useMobileSessionSnapshot()) ?? "signed-out";
  return (
    <ScreenStateScope key={accountScope}>
      <MissingOrdersScreenBody />
    </ScreenStateScope>
  );
}

function MissingOrdersScreenBody() {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const tc = useCopy();
  /*
   * Founder call 2026-08-14: filing a claim and checking a filed one are two different
   * errands, so they became two sub-sections instead of one long scroll. Only the claim
   * list moved — the quick cards and FAQ stay with the form, because they exist to help
   * someone fill it in.
   */
  const [section, setSection] = useState<MissingOrdersSectionId>("create");
  const router = useRouter();
  const { width } = useWindowDimensions();
  // Local design mix: the whole picked page on a phone (owner, "3 > apply", 2026-10-15).
  const guide =
    width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideMissing");
  const [guideReceipt, setGuideReceipt] = useState<MissingSentReceipt | null>(
    null,
  );
  /*
   * A claim can finish sending after the window crossed the desktop line, so a sent
   * claim shows on the page drawn when it lands, not the page that sent it: the
   * phone page opens its "claim sent" page, and both pages move to the claim list
   * (on the wide page the new row is the confirmation).
   */
  const guideNow = useRef(guide);
  useEffect(() => {
    guideNow.current = guide;
  }, [guide]);
  const showSentClaim = (receipt: MissingSentReceipt) => {
    if (guideNow.current) {
      setGuideReceipt(receipt);
    }
    setSection("review");
  };

  if (guide) {
    if (guideReceipt) {
      return (
        <MissingSentGuide
          onShop={() => router.push("/brand" as never)}
          onViewStatus={() => {
            setGuideReceipt(null);
            setSection("review");
          }}
          receipt={guideReceipt}
        />
      );
    }
    const shell = {
      // Back as every page goes back; opened from a link, Profile takes its place.
      onBack: () => goBackOr(router, "/profile"),
      onSection: setSection,
    };
    return section === "create" ? (
      <MissingOrdersFormPanel
        guide={shell}
        onSent={showSentClaim}
        // The picked page stays put: its "claim sent" page leads to the list.
        onSubmitted={() => undefined}
      />
    ) : (
      <MissingOrdersClaimHistory guide={shell} />
    );
  }

  return (
    /*
     * The shared Profile sub-page layout — see ProfileSubPageFrame. It supplies the back
     * bar, the sheet and the edge-to-edge shell this page used to hand-roll.
     *
     * `keyboardAware` replaces the KeyboardAwareScreen this page wrapped itself in (Wave
     * B/B2): the frame mounts the same component, so the long multi-field claim form
     * keeps its keyboard-occlusion fix. Layout no-op on web.
     */
    <ProfileSubPageFrame keyboardAware title={tc(webMissingOrdersPage.title)}>
      {/* Above the tabs on purpose: it names the PAGE, so it belongs to both halves. */}
      <View style={styles.pageHeaderCopy}>
        <Text style={styles.formTitle}>{tc(webMissingOrdersPage.title)}</Text>
        <Text style={styles.formIntro}>{tc(webMissingOrdersPage.intro)}</Text>
      </View>
      <CustomerSectionTabs
        items={[
          {
            id: "create",
            icon: PlusIcon,
            label: tc(webMissingOrdersPage.sectionTabs.create),
          },
          {
            id: "review",
            icon: HourglassIcon,
            label: tc(webMissingOrdersPage.sectionTabs.review),
          },
        ]}
        onValueChange={setSection}
        value={section}
      />
      {section === "create" ? (
        <>
          {/* Sending a member to their claim the moment one is filed is the point of
              splitting the page: the new row IS the confirmation. */}
          <MissingOrdersFormPanel
            onSent={showSentClaim}
            onSubmitted={() => setSection("review")}
          />
          {/* FAQ first (owner call 2026-08-15): it answers the question a member arrives
              with. The cards are where they go next, once the FAQ has not settled it. */}
          <MissingOrdersFaqSection />
          <MissingOrdersQuickCards />
        </>
      ) : (
        <MissingOrdersClaimHistory />
      )}
    </ProfileSubPageFrame>
  );
}

/*
 * The rules a member has to meet, ABOVE the claim form (founder call 2026-08-14).
 *
 * They used to be three quiet bullets inside the form, below the fields they govern —
 * where only someone already finished would read them. Design A of four, with the
 * founder's three amendments: plain-text heading (A's header glyph dropped), one icon per
 * rule (kept from design D), and readable body text.
 */
const MISSING_ORDER_NOTICE_ICONS = [
  ClaimWindowIcon,
  ReportDelayIcon,
  CommissionRuleIcon,
] as const;

function MissingOrdersSubmitNotice() {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();

  return (
    <View style={styles.submitNotice}>
      <View style={styles.submitNoticeHeader}>
        <Text style={styles.submitNoticeTitle}>
          {tc(webMissingOrdersPage.submitNotice.title)}
        </Text>
      </View>
      {webMissingOrdersPage.submitNotice.rules.map((rule, index) => {
        const Glyph = MISSING_ORDER_NOTICE_ICONS[index];
        return (
          <View key={rule} style={styles.submitNoticeRow}>
            <Glyph
              color={colors.primary}
              size={16}
              strokeWidth={typography.iconStrokeWidth}
            />
            <Text style={styles.submitNoticeText}>{tc(rule)}</Text>
          </View>
        );
      })}
      {/*
       * #1873 — the reorder trap, explained BEFORE a claim is filed.
       *
       * A member who clicks through GoGoCash once and then reorders inside the
       * shop's own app generates no tracked session, so the network never posts
       * a conversion. A missing-order claim cannot recover it either: with no
       * click, there is nothing for the network to match the claim against.
       * Saying so here is the only thing that helps — it turns an invisible
       * loss into a rule the member can act on, and spares them a claim that
       * was never going to succeed.
       *
       * Static literal, never an interpolated string: `tc()` resolves Thai by
       * looking the ENGLISH text up in the catalogue, so a template literal
       * could never match a key and would silently fall back to English.
       */}
      <View style={styles.submitNoticeRow}>
        <CommissionRuleIcon
          color={colors.primary}
          size={16}
          strokeWidth={typography.iconStrokeWidth}
        />
        <Text style={styles.submitNoticeText}>
          {tc(
            "One visit from GoGoCash tracks one order. Before your next order, start from GoGoCash again, or it may not earn cashback.",
          )}
        </Text>
      </View>
    </View>
  );
}

/** The picked page's frame (top bar and tabs), when the design mix shows it. */
type MissingGuideShell = {
  onBack(): void;
  onSection(section: MissingSection): void;
};

function MissingOrdersFormPanel({
  guide,
  onSent,
  onSubmitted,
}: {
  guide?: MissingGuideShell;
  /** The picked page shows "claim sent" from this receipt. */
  onSent?: (receipt: MissingSentReceipt) => void;
  onSubmitted: () => void;
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const toast = useToast();
  const env = getMobileEnv();
  const queryClient = useQueryClient();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  // #1011 — do not reuse home brandCatalog page-1 (limit=20).
  // #1093 — and do not reuse directory browse either: it lists only Active
  // brands, and its 80-row page 1 is an arbitrary slice of an unsorted public
  // query, which is how Shopee and Lazada went missing here. A claim is filed
  // against a PAST purchase, so the form needs every brand, live or not.
  const liveBackend = env.accountDataSource === "backend";
  // #1861 slice 2 — whether the receipt picker reaches the live backend. The
  // flag is dark by default AND web-only (the platform gate lives inside
  // isMissingOrderEvidenceUploadEnabled, injected as Platform.OS): the web
  // picker ships today, while the NATIVE picker is a separate store-build
  // slice — a native build with the env var set must keep today's
  // "unavailable" notice.
  const evidenceUploadEnabled =
    liveBackend && isMissingOrderEvidenceUploadEnabled();
  const receiptBoxHidden = liveBackend && !evidenceUploadEnabled;
  const browseResource = useClaimBrandOptions(liveBackend);
  const profileResource = useCustomerAccountResource({
    fixtureData: { _id: MISSING_ORDERS_USER_ID, provider: "fixture" },
    resourceId: "profile",
  });
  const requestIdentity = profileResource.requestIdentity;
  const formOwnerRef = useScreenRef("missingOrders.form.owner", requestIdentity);
  if (!formOwnerRef.current && requestIdentity) {
    formOwnerRef.current = requestIdentity;
  }
  const formReady = !liveBackend || Boolean(formOwnerRef.current);
  const profileUserId = useMemo(() => {
    if (isUserProfileResponse(profileResource.data)) {
      return profileResource.data._id.trim();
    }
    return liveBackend ? "" : MISSING_ORDERS_USER_ID;
  }, [liveBackend, profileResource.data]);
  const shopOptions = useMemo(() => {
    if (liveBackend) {
      // #1342 — live brands first, delisted ones after, each group keeping the
      // API's name order.
      //
      // Deliberately a SORT, not a filter. A claim is filed against a PAST
      // purchase, so a brand that has since gone dark is still claimable —
      // removing those is the regression #1093 fixed when Shopee and Lazada
      // vanished from this form. The reported confusion was delisted entries
      // sitting among live ones, and ordering fixes that without costing anyone
      // a claim. The "No longer live" badge still marks them.
      return browseResource.status === "ready" && browseResource.brands
        ? sortClaimBrandOptionsLiveFirst(
            browseResource.brands.map((option) => ({
              label: option.brand,
              live: option.live,
              offerId: option.id,
            })),
          )
        : [];
    }

    return MISSING_ORDERS_SHOPS.map((label) => ({
      label,
      live: true,
      offerId: "",
    }));
  }, [browseResource.brands, browseResource.status, liveBackend]);
  const catalogStateResource = useMemo(() => {
    const base = {
      endpoint: "/offer",
      retry: browseResource.retry,
      source: env.accountDataSource,
    };
    if (
      liveBackend &&
      browseResource.status === "ready" &&
      shopOptions.length === 0
    ) {
      return { ...base, data: null, error: null, status: "empty" as const };
    }
    if (liveBackend && browseResource.status === "loading") {
      return { ...base, data: null, error: null, status: "loading" as const };
    }
    if (liveBackend && browseResource.status === "error") {
      return {
        ...base,
        data: null,
        error: browseResource.error ?? new Error("Failed to load brands"),
        status: "error" as const,
      };
    }
    return {
      ...base,
      data: shopOptions,
      error: null,
      status: "ready" as const,
    };
  }, [
    browseResource.error,
    browseResource.retry,
    browseResource.status,
    env.accountDataSource,
    liveBackend,
    shopOptions,
  ]);
  const [attachments, setAttachments] = useScreenState<
    readonly MissingOrderImage[]
  >("missingOrders.form.attachments", []);
  const [submitError, setSubmitError] = useScreenState<string | null>(
    "missingOrders.form.submitError",
    null,
  );
  const [submitting, setSubmitting] = useScreenState(
    "missingOrders.form.submitting",
    false,
  );
  // The success modal stays with this panel, not the scope: both pages leave the
  // form when a claim is sent, and a kept flag would reopen it over the next claim.
  const [submittedOpen, setSubmittedOpen] = useState(false);
  // UX-13-AC05 — the reference the server returned for the accepted claim, or
  // null when the transport answered without one (the row is then omitted —
  // never invented).
  const [submittedClaimId, setSubmittedClaimId] = useState<string | null>(null);
  // #1861 slice 2 — ONE aggregate progress figure for the claim: the server
  // contract is one atomic multipart request that succeeds or 400s whole, so
  // per-file progress would be fiction (per-file status is slice 3's contract).
  const [uploadProgress, setUploadProgress] = useScreenState<{
    loaded: number;
    total: number;
  } | null>("missingOrders.form.uploadProgress", null);
  // Retry is offered only after a real evidence-submit failure — never after a
  // local validation refusal, where "try again" would just re-run validation.
  const [submitRetryAvailable, setSubmitRetryAvailable] = useScreenState(
    "missingOrders.form.submitRetryAvailable",
    false,
  );
  // #1861 slice 3 — the one file the server's 400 named, or null. Null means
  // no chip is marked (the flag-off tree and every unparseable failure stay
  // exactly as shipped). The whole claim was refused — nothing stored — so at
  // most ONE chip carries a failed mark and none may claim success.
  const [evidenceRejection, setEvidenceRejection] =
    useScreenState<MissingOrderEvidenceRejection | null>(
      "missingOrders.form.evidenceRejection",
      null,
    );
  const uploadAbortRef = useScreenRef<(() => void) | null>(
    "missingOrders.form.uploadAbort",
    null,
  );
  const [shop, setShop] = useScreenState("missingOrders.form.shop", "");
  const [selectedOfferId, setSelectedOfferId] = useScreenState(
    "missingOrders.form.offerId",
    "",
  );
  const [orderId, setOrderId] = useScreenState("missingOrders.form.orderId", "");
  const [amount, setAmount] = useScreenState("missingOrders.form.amount", "");
  const [purchaseDate, setPurchaseDate] = useScreenState(
    "missingOrders.form.purchaseDate",
    "",
  );
  const [note, setNote] = useScreenState("missingOrders.form.note", "");
  const [shopOpen, setShopOpen] = useState(false);
  const [shopAnchor, setShopAnchor] = useState<LayoutRectangle | null>(null);
  // #1093 — type-to-filter. The full brand list ships in one response, so the
  // combobox filters locally instead of a request per keystroke.
  const [shopQuery, setShopQuery] = useScreenState("missingOrders.form.shopQuery", "");
  const filteredShopOptions = useMemo(() => {
    const needle = shopQuery.trim().toLowerCase();
    if (!needle) {
      return shopOptions;
    }
    return shopOptions.filter((option) =>
      option.label.toLowerCase().includes(needle),
    );
  }, [shopOptions, shopQuery]);

  /*
   * A claim in flight owns the draft it sent. Its success clears the form and its
   * refusal marks a chip by file name, so an edit made while it runs would be wiped
   * by the one or judged by the other. The draft is shut from the moment a validated
   * claim starts until it settles, on whichever page is drawn: these guards refuse
   * every edit, and the pages show it (read-only fields on the wide page, the check
   * pop-up on the phone page). A screen ref, not state, so a claim started in this
   * same frame, or on the page this one replaced, already counts.
   */
  const claimInFlightRef = useScreenRef("missingOrders.form.claimInFlight", false);
  const unlessSending =
    <Args extends unknown[]>(edit: (...args: Args) => void) =>
    (...args: Args) => {
      if (claimInFlightRef.current) return;
      edit(...args);
    };
  const editShop = unlessSending((option: { label: string; offerId: string }) => {
    setShop(option.label);
    setSelectedOfferId(option.offerId);
  });
  const editOrderId = unlessSending(setOrderId);
  const editAmount = unlessSending(setAmount);
  const editPurchaseDate = unlessSending(setPurchaseDate);
  const editNote = unlessSending(setNote);

  const hasAttachment = attachments.length > 0;
  // 0% until the transport reports a computable total — never a fake estimate.
  const uploadPercent =
    uploadProgress && uploadProgress.total > 0
      ? Math.min(
          100,
          Math.round((uploadProgress.loaded / uploadProgress.total) * 100),
        )
      : 0;

  const addImages = unlessSending((images: MissingOrderImage[]) => {
    // #1861: the cap refuses OUT LOUD. The old .slice() kept the limit but ate
    // the overflow silently, so a member who picked 8 images saw 5 with no
    // explanation. The copy already exists in both locales
    // (missingOrdersAttachmentMaxReached) — it was authored and never wired.
    setAttachments((prev) => {
      const merged = [...prev, ...images];
      if (merged.length > MAX_MISSING_ORDER_IMAGES) {
        toast.show(tc("You can add up to 5 images."));
      }
      return merged.slice(0, MAX_MISSING_ORDER_IMAGES);
    });
    setSubmitError(null);
    // A fresh pick may re-add a file with the failed one's name; the old
    // verdict belongs to the old bytes, not the new pick.
    setEvidenceRejection(null);
  });
  const removeImage = unlessSending((id: string) => {
    // Removing the failed file IS the recovery — its mark leaves with it.
    const removed = attachments.find((image) => image.id === id);
    if (removed && evidenceRejection && removed.name === evidenceRejection.file) {
      setEvidenceRejection(null);
    }
    setAttachments((prev) => prev.filter((image) => image.id !== id));
  });

  /*
   * Clears the whole claim, with no confirm step (founder call 2026-08-14, taken knowing
   * a mis-tap loses what was typed). Resets the DRAFT only: the submitted-claim modal and
   * the brand catalog are not this button's business.
   */
  const clearDraft = () => {
    setShop("");
    setSelectedOfferId("");
    setOrderId("");
    setAmount("");
    setPurchaseDate("");
    setNote("");
    setAttachments([]);
    setSubmitError(null);
    setEvidenceRejection(null);
    setShopOpen(false);
    setShopQuery("");
  };
  // The Clear button is an edit like any other; only a landed claim clears a sent draft.
  const handleClear = unlessSending(clearDraft);

  // What the picked page's "claim sent" shows: this claim as it was sent.
  const receiptFor = (claimId: string | null): MissingSentReceipt => ({
    amount: amount.trim(),
    at: Date.now(),
    claimId,
    orderId: orderId.trim(),
    purchaseDate: purchaseDate.trim(),
    shop,
  });

  const handleSubmit = () => {
    /*
     * A claim is a money-RECOVERY request: a second one opens a duplicate case
     * against the same order. Disabling the controls below is the visible half
     * of that, but a disabled control is a race, not a lock — the tap that
     * lands in the same frame as the state update still arrives. This is the
     * lock.
     */
    if (submitting) return;
    // The same-frame second tap: `submitting` changes on the next render,
    // the ref at once.
    if (claimInFlightRef.current) return;
    // The field and attachment checks below run before any request: the
    // message says what is missing, and they make no haptic. Only the server's
    // refusal (the catch further down) is a failure.
    if (env.accountDataSource !== "backend" && !hasAttachment) {
      setSubmitError(attachmentRequiredMessage);
      return;
    }

    if (env.accountDataSource === "backend") {
      const formOwner = formOwnerRef.current;
      // #1012 — GET /user/profile returns `_id`, not `id`.
      if (
        !formOwner ||
        !profileUserId ||
        !shop.trim() ||
        !selectedOfferId ||
        !orderId.trim() ||
        !amount.trim() ||
        !purchaseDate.trim()
      ) {
        setSubmitError(MISSING_ORDER_REQUIRED_FIELDS_MESSAGE);
        setSubmitRetryAvailable(false);
        return;
      }

      claimInFlightRef.current = true;
      setSubmitting(true);
      setSubmitRetryAvailable(false);
      // A validated submit starts clean: an earlier refusal's message must not
      // outlive the attempt that fixed it — nor may the last attempt's failed
      // chip mark outlive the attempt now in flight.
      setSubmitError(null);
      setEvidenceRejection(null);
      void (async () => {
        // Set once the claim is filed and its draft cleared; the claim list is read
        // again only then, after the lock ends (the end of this function).
        let filed = false;
        try {
          const sessionStore = await getSharedSessionStore();
          if (
            !sessionStore ||
            !mobileSessionMatchesIdentity(
              await sessionStore.getSession(),
              formOwner,
            )
          ) {
            throw new ApiError(
              "The signed-in account changed before claim submission.",
              409,
              "SESSION_CHANGED",
            );
          }
          const claim = {
            amount: amount.trim(),
            apiUrl: env.apiUrl,
            note: note.trim(),
            offerId: selectedOfferId,
            orderId: orderId.trim(),
            purchaseDate: purchaseDate.trim(),
            requestIdentity: formOwner,
          };
          let response: unknown;
          if (evidenceUploadEnabled) {
            // #1861 slice 2 — the same atomic claim, now carrying the picked
            // receipts. Progress + abort come from the resource handle; the
            // 0-file case still rides this path so flag-on web has ONE submit
            // transport.
            setUploadProgress(null);
            const handle = submitMissingOrderWithEvidence(
              {
                ...claim,
                files: attachments.map((image) => ({
                  file: image.file,
                  name: image.name,
                  uri: image.uri,
                })),
              },
              {
                onUploadProgress: (loaded, total) =>
                  setUploadProgress({ loaded, total }),
              },
            );
            uploadAbortRef.current = handle.abort;
            response = await handle.promise;
          } else {
            response = await submitMissingOrder({ ...claim, files: [] });
          }
          setSubmittedClaimId(readMissingOrderClaimId(response));
          if (
            !sessionStore ||
            !mobileSessionMatchesIdentity(
              await sessionStore.getSession(),
              formOwner,
            )
          ) {
            throw new ApiError(
              "The signed-in account changed during claim submission.",
              409,
              "SESSION_CHANGED",
            );
          }
          setSubmitError(null);
          playHaptic("saveLanded");
          setSubmittedOpen(true);
          onSent?.(receiptFor(readMissingOrderClaimId(response)));
          onSubmitted();
          // The form's state outlives this panel (ScreenStateScope), so a sent
          // claim clears it: the next claim starts empty. The draft was shut while
          // the claim ran, so what this clears is exactly what was sent.
          clearDraft();
          filed = true;
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            // Member-initiated cancel: back to an editable form with the
            // picked files intact — an outcome, not an error state.
            return;
          }
          // #1861 slice 3 — a parsed EVIDENCE_FILE_REJECTED additionally marks
          // the named file's chip and keeps its named banner; every other
          // refusal shows the owner's one line per problem (13 Nov 2026).
          const evidenceRejected = evidenceUploadEnabled
            ? readMissingOrderEvidenceRejection(error)
            : null;
          setSubmitError(
            evidenceRejected
              ? formatMissingOrderApiError(error)
              : formatMissingOrderSubmitError(error),
          );
          setEvidenceRejection(evidenceRejected);
          // The claim state is untouched, so Try again can re-submit the SAME
          // claim — including the server's named 400 refusals. Never for a
          // repeat claim (#3094): the order is already tracked or claimed, so
          // filing it again cannot succeed.
          setSubmitRetryAvailable(
            evidenceUploadEnabled && !isMissingOrderRepeatClaimError(error),
          );
          playHaptic("saveFailed");
        } finally {
          claimInFlightRef.current = false;
          uploadAbortRef.current = null;
          setUploadProgress(null);
          setSubmitting(false);
        }
        // The claim list is read again after the lock ends. The read is a POST with
        // no client time limit, and a slow one must not keep the next claim's form
        // shut. Its own failure stays with the list (it never rejects here).
        if (filed) {
          await queryClient.invalidateQueries({
            queryKey: resolveMissingOrderHistoryQueryKey(env.apiUrl, formOwner),
          });
        }
      })();
      return;
    }

    setSubmitError(null);
    playHaptic("saveLanded");
    setSubmittedOpen(true);
    onSent?.(receiptFor(null));
    onSubmitted();
    clearDraft();
  };

  /*
   * The picked page's Next: the same fields today's submit needs, checked up
   * front so the check pop-up only opens on a claim that can be sent. The
   * submit keeps its own checks as the backstop.
   */
  const handleGuideNext = (): boolean => {
    const missingField =
      !shop.trim() ||
      !orderId.trim() ||
      !amount.trim() ||
      !purchaseDate.trim() ||
      (env.accountDataSource === "backend" && !selectedOfferId);
    // Checked on the device, nothing sent: no haptic.
    if (missingField) {
      setSubmitError(MISSING_GUIDE_REQUIRED_MESSAGE);
      setSubmitRetryAvailable(false);
      return false;
    }
    if (env.accountDataSource !== "backend" && !hasAttachment) {
      setSubmitError(attachmentRequiredMessage);
      return false;
    }
    setSubmitError(null);
    return true;
  };

  if (guide) {
    return (
      <MissingFillGuide
        amount={amount}
        errors={
          submitError
            ? [
                tc(
                  submitError === MISSING_ORDER_REQUIRED_FIELDS_MESSAGE
                    ? MISSING_GUIDE_REQUIRED_MESSAGE
                    : submitError,
                ),
              ]
            : []
        }
        note={note}
        onBack={guide.onBack}
        onCancelUpload={() => uploadAbortRef.current?.()}
        onChangeAmount={editAmount}
        onChangeNote={editNote}
        onChangeOrderId={editOrderId}
        onChangePurchaseDate={editPurchaseDate}
        onNext={handleGuideNext}
        onPickShop={editShop}
        onRetryShops={() => browseResource.retry?.()}
        onSection={guide.onSection}
        onSubmit={handleSubmit}
        orderId={orderId}
        photos={{
          // Off where today's page hides the receipt box (owner pick A, 13 Nov 2026).
          enabled: env.accountDataSource !== "backend" || evidenceUploadEnabled,
          failed: evidenceRejection
            ? {
                file: evidenceRejection.file,
                reason: tc(
                  formatMissingOrderEvidenceRejectionReason(
                    evidenceRejection.reason,
                  ),
                ),
              }
            : null,
          items: attachments,
          max: MAX_MISSING_ORDER_IMAGES,
          onAdd: () => {
            if (claimInFlightRef.current) return;
            pickMissingOrderImages(addImages);
          },
          onRemove: removeImage,
        }}
        purchaseDate={purchaseDate}
        ready={formReady}
        shop={shop}
        shopOptions={shopOptions}
        shopsStatus={catalogStateResource.status}
        submitting={submitting}
        uploading={submitting && evidenceUploadEnabled}
      />
    );
  }

  return (
    <View
      style={[styles.formPanel, { pointerEvents: formReady ? "auto" : "none" }]}
    >
      <MissingOrdersSubmitNotice />

      {/* ONE framed section, per the founder's pick: the two field groups and the
          submit row read as a single card rather than loose blocks on the sheet.
          The bullets and the inline error sit BETWEEN those blocks, so they come
          inside the frame with them. */}
      <View style={styles.formCard}>
        <View style={styles.sectionStack}>
            <MissingOrdersFormSection
            divided={false}
            headerAction={
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: submitting }}
                disabled={submitting}
                hitSlop={TAP_TARGET_HIT_SLOP}
                onPress={handleClear}
                style={styles.clearDataButton}
              >
                <Text style={styles.clearDataText}>
                  {tc(webMissingOrdersPage.clearActionLabel)}
                </Text>
              </Pressable>
            }
            section={purchaseSection}
          >
            {env.accountDataSource === "backend" &&
            catalogStateResource.status !== "ready" ? (
              <CustomerAccountResourceState
                embedded
                emptyBody="No eligible merchants are available for a missing conversion claim."
                emptyTitle="No merchants available"
                resource={catalogStateResource}
                resourceLabel="merchant catalog"
              />
            ) : null}
            <MissingOrdersSelectField
              disabled={
                submitting ||
                (env.accountDataSource === "backend" &&
                  catalogStateResource.status !== "ready")
              }
              helper={purchaseSection.fields[0].helper}
              label={purchaseSection.fields[0].label}
              onMeasure={setShopAnchor}
              onOpen={() => {
                // Fresh filter each time the menu opens — a stale needle would
                // hide the list the user came back to browse.
                setShopQuery("");
                setShopOpen(true);
              }}
              open={shopOpen}
              required
              value={shop}
            />
            <MissingOrdersTextField
              helper={purchaseSection.fields[1].helper}
              label={purchaseSection.fields[1].label}
              onChangeText={editOrderId}
              readOnly={submitting}
              required
              value={orderId}
            />
            <MissingOrdersTextField
              helper={purchaseSection.fields[2].helper}
              keyboardType="decimal-pad"
              label={purchaseSection.fields[2].label}
              onChangeText={editAmount}
              readOnly={submitting}
              required
              value={amount}
            />
            <MissingOrdersDateField
              helper={purchaseSection.fields[3].helper}
              label={purchaseSection.fields[3].label}
              onChange={editPurchaseDate}
              readOnly={submitting}
              required
              value={purchaseDate}
            />
          </MissingOrdersFormSection>
          {/* #1434 — the "Your GoGoCash account" section is gone. It was a
              read-only echo of an id the member cannot change and did not need to
              check: the claim is attached to the logged-in account server-side and
              the field was never part of the submit payload. Showing it asked the
              member to verify our own bookkeeping mid-form. `profileUserId` is
              still required to submit (see handleSubmit) — only the display is
              removed. */}
          <MissingOrdersFormSection
            section={receiptBoxHidden ? extraSectionNoPhotos : extraSection}
          >
            <MissingOrdersTextField
              helper={extraSection.fields[0].helper}
              label={extraSection.fields[0].label}
              multiline
              onChangeText={editNote}
              readOnly={submitting}
              value={note}
            />
            {receiptBoxHidden ? null : (
              // Owner pick A, 13 Nov 2026: backend mode without the evidence
              // flag (or on native, where the flag resolves off) hides the
              // receipt box — the resource still 503s any file that slips past.
              // #1861 slice 2 — the EXISTING picker (already shipping in
              // fixtures mode), now also rendered in backend mode when the
              // evidence flag is on for this web build.
              <MissingOrdersAttachmentField
                attachments={attachments}
                disabled={submitting}
                helper={extraSection.fields[1].helper}
                label={extraSection.fields[1].label}
                onAdd={addImages}
                onRemove={removeImage}
                rejection={evidenceRejection}
              />
            )}
          </MissingOrdersFormSection>
        </View>

        {submitError ? (
          <View style={styles.submitErrorBlock}>
            <Text accessibilityRole="alert" style={styles.submitError}>
              {tc(submitError)}
            </Text>
            {submitRetryAvailable ? (
              <Pressable
                accessibilityRole="button"
                disabled={submitting}
                hitSlop={TAP_TARGET_HIT_SLOP}
                onPress={handleSubmit}
                style={[
                  styles.submitRetryButton,
                  submitting ? styles.submitRetryButtonDisabled : null,
                ]}
              >
                <Text style={styles.submitRetryText}>{tc("Try again")}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {submitting && evidenceUploadEnabled ? (
          <View style={styles.uploadProgressBlock}>
            {/* ONE aggregate bar for the whole claim: the server accepts or
                400s the multipart request atomically, so a per-file breakdown
                would be invented (slice 3 owns per-file status). The fill's
                width is set directly from the transport's own progress events —
                no animated layer exists, so there is no motion for
                useReducedMotion to reduce: reduced-motion safe by construction. */}
            <View
              accessibilityLabel={tc("Uploading your claim…")}
              accessibilityRole="progressbar"
              // RN's cross-platform aria-value* props (0.71+): react-native-web
              // writes them straight to the DOM attributes, native maps them to
              // accessibilityValue — one spelling serves both.
              aria-valuemax={100}
              aria-valuemin={0}
              aria-valuenow={uploadPercent}
              style={styles.uploadProgressTrack}
            >
              <View
                style={[
                  styles.uploadProgressFill,
                  { width: `${uploadPercent}%` },
                ]}
              />
            </View>
            <View style={styles.uploadProgressMetaRow}>
              <Text style={styles.uploadProgressLabel}>
                {tc("Uploading your claim…")}
              </Text>
              <Pressable
                accessibilityRole="button"
                hitSlop={TAP_TARGET_HIT_SLOP}
                onPress={() => uploadAbortRef.current?.()}
                style={styles.uploadCancelButton}
              >
                <Text style={styles.uploadCancelText}>{tc("Cancel")}</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Footer mirrors the web: a top-bordered action row with the green pill
            submit, right-aligned on desktop and stacked full-width on mobile. */}
        <View
          style={[styles.formFooter, isDesktop ? styles.formFooterDesktop : null]}
        >
          <MotionPressable
            disabled={submitting}
            onPress={handleSubmit}
            pressScale={0.98}
            style={[
              styles.submitButton,
              isDesktop ? styles.submitButtonDesktop : null,
              submitting ? styles.submitButtonDisabled : null,
            ]}
          >
            <Text style={styles.submitButtonText}>
              {submitting
                ? tc("Loading…")
                : tc(webMissingOrdersPage.submitActionLabel)}
            </Text>
          </MotionPressable>
        </View>
      </View>

      {shopOpen ? (
        <Modal
          animationType="none"
          onRequestClose={() => setShopOpen(false)}
          transparent
          visible
        >
          <Pressable
            accessibilityLabel={tc("Close")}
            onPress={() => setShopOpen(false)}
            style={styles.dropdownBackdrop}
          />
          {/* Anchored under the shop field (web parity: the <Select> menu opens below it). */}
          <View
            style={[
              styles.dropdownAnchoredMenu,
              shopAnchor
                ? {
                    left: shopAnchor.x,
                    top: shopAnchor.y + shopAnchor.height + 4,
                    width: shopAnchor.width,
                  }
                : styles.dropdownMenuFallback,
            ]}
          >
            {/* #1093 — combobox: the brand list is long enough that scrolling it
                was the reported blocker. Autofocused so the keyboard is already
                up when the menu opens. */}
            <View style={styles.dropdownSearchRow}>
              <SearchIcon
                color={colors.muted}
                size={18}
                strokeWidth={typography.iconStrokeWidth}
              />
              <TextInput
                accessibilityLabel={tc("Search brands")}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                onChangeText={setShopQuery}
                placeholder={tc("Search brands")}
                placeholderTextColor={colors.placeholder}
                style={styles.dropdownSearchInput}
                value={shopQuery}
              />
            </View>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={styles.dropdownScroll}
            >
              {filteredShopOptions.length === 0 ? (
                <Text style={styles.dropdownEmptyText}>
                  {tc("No brands match your search.")}
                </Text>
              ) : null}
              {filteredShopOptions.map((option) => {
                const selected = shop === option.label;
                return (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    key={option.offerId || option.label}
                    onPress={() => {
                      if (claimInFlightRef.current) return;
                      // Only a real change ticks: the store already chosen changes nothing.
                      if (!selected) playHaptic("segmentChange");
                      editShop(option);
                      setShopOpen(false);
                    }}
                    style={styles.dropdownOption}
                  >
                    <Text
                      style={[
                        styles.dropdownOptionText,
                        selected ? styles.dropdownOptionTextSelected : null,
                      ]}
                    >
                      {option.label}
                    </Text>
                    {/* A retired brand stays selectable — the claim is about a past
                        purchase — but says so, so the choice is not a surprise. */}
                    {option.live ? null : (
                      <Text style={styles.dropdownOptionHint}>
                        {tc("No longer live")}
                      </Text>
                    )}
                    {selected ? (
                      <CheckIcon
                        color={colors.primaryDark}
                        size={18}
                        strokeWidth={typography.iconStrokeWidth}
                      />
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </Modal>
      ) : null}

      {submittedOpen ? (
        <Modal
          animationType="fade"
          onRequestClose={() => setSubmittedOpen(false)}
          transparent
          visible
        >
          <View style={styles.successRoot}>
            <View style={styles.successCard}>
              <View style={styles.successBadge}>
                <CheckIcon color={colors.white} size={36} strokeWidth={2.6} />
              </View>
              <Text style={styles.successTitle}>
                {tc("Order Tracking Submitted!")}
              </Text>
              <Text style={styles.successBody}>
                {tc("You can track the result on order transaction in wallet.")}
              </Text>
              {submittedClaimId ? (
                <Text style={styles.successBody} testID="missing-order-claim-reference">
                  {tc("Reference ID: {id}", { id: submittedClaimId })}
                </Text>
              ) : null}
              <View style={styles.successActions}>
                <Link asChild href="/wallet">
                  <MotionPressable
                    onPress={() => setSubmittedOpen(false)}
                    pressScale={0.98}
                    style={styles.successOutlineButton}
                  >
                    <Text style={styles.successOutlineButtonText}>
                      {tc("Go to Wallet")}
                    </Text>
                  </MotionPressable>
                </Link>
                <Link asChild href="/brand">
                  <MotionPressable
                    onPress={() => setSubmittedOpen(false)}
                    pressScale={0.98}
                    style={styles.successPrimaryButton}
                  >
                    <Text style={styles.successPrimaryButtonText}>
                      {tc("Shop More!")}
                    </Text>
                  </MotionPressable>
                </Link>
              </View>
            </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

function MissingOrdersFormSection({
  children,
  divided = true,
  headerAction,
  section,
}: {
  children: ReactNode;
  /**
   * #1432 — sections are separated by a rule, not by their own card. The first
   * one on the page opens without a divider so the page does not start with a
   * stray line under the form header.
   */
  divided?: boolean;
  /**
   * Optional control shown directly UNDER this section's description, above its fields.
   * Clear Data lives here (founder call 2026-08-14) — where the fields it wipes begin,
   * rather than floating above the whole form.
   */
  headerAction?: ReactNode;
  section: Pick<MissingOrdersSection, "title"> & { readonly help: string };
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const tc = useCopy();
  return (
    <View style={[styles.formSection, divided ? styles.formSectionDivided : null]}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>{tc(section.title)}</Text>
        <Text style={styles.sectionHelp}>{tc(section.help)}</Text>
        {headerAction}
      </View>
      <View style={styles.fieldStack}>{children}</View>
    </View>
  );
}

// Outlined text input with a MUI-style floating label (web parity): the label sits as the
// placeholder when empty + unfocused, and floats onto the border once focused or filled.
function MissingOrdersTextField({
  helper,
  keyboardType,
  label,
  multiline,
  onChangeText,
  readOnly,
  required,
  value,
}: {
  helper: string;
  keyboardType?: "decimal-pad" | "default";
  label: string;
  multiline?: boolean;
  onChangeText?: (text: string) => void;
  readOnly?: boolean;
  required?: boolean;
  value: string;
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  const labelText = `${tc(label)}${required ? " *" : ""}`;
  const floated = focused || value.length > 0;
  return (
    <View style={styles.fieldGroup}>
      <View
        style={[
          styles.inputBox,
          multiline ? styles.inputBoxMultiline : null,
          focused ? styles.inputBoxFocused : null,
        ]}
      >
        {floated ? (
          <Text
            style={[
              styles.floatLabel,
              focused ? styles.floatLabelFocused : null,
            ]}
          >
            {labelText}
          </Text>
        ) : null}
        <TextInput
          editable={!readOnly}
          keyboardType={keyboardType ?? "default"}
          multiline={multiline}
          onBlur={() => setFocused(false)}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          placeholder={floated ? "" : labelText}
          placeholderTextColor={colors.placeholder}
          style={[
            styles.fieldInput,
            multiline ? styles.fieldInputMultiline : null,
          ]}
          value={value}
        />
      </View>
      <Text style={styles.fieldHelper}>{tc(helper)}</Text>
    </View>
  );
}

// Outlined select field that opens the store dropdown (web parity: a <Select> with a caret).
function MissingOrdersSelectField({
  disabled = false,
  helper,
  label,
  onMeasure,
  onOpen,
  open,
  required,
  value,
}: {
  disabled?: boolean;
  helper: string;
  label: string;
  onMeasure: (rect: LayoutRectangle) => void;
  onOpen: () => void;
  open: boolean;
  required?: boolean;
  value: string;
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const ref = useRef<View>(null);
  const labelText = `${tc(label)}${required ? " *" : ""}`;
  const floated = open || value.length > 0;
  const handlePress = () => {
    if (disabled) return;
    // Open immediately, then anchor the menu under the field once measured (best-effort).
    onOpen();
    ref.current?.measureInWindow((x, y, fieldWidth, fieldHeight) =>
      onMeasure({ height: fieldHeight, width: fieldWidth, x, y }),
    );
  };
  return (
    <View style={styles.fieldGroup}>
      <Pressable
        accessibilityState={{ disabled }}
        accessibilityRole="button"
        disabled={disabled}
        onPress={handlePress}
        ref={ref}
        style={[
          styles.inputBox,
          open ? styles.inputBoxFocused : null,
          disabled ? styles.disabledButton : null,
        ]}
      >
        {floated ? (
          <Text
            style={[styles.floatLabel, open ? styles.floatLabelFocused : null]}
          >
            {labelText}
          </Text>
        ) : null}
        <Text
          style={[styles.fieldInput, value ? null : styles.fieldPlaceholder]}
        >
          {value || (floated ? "" : labelText)}
        </Text>
        <ChevronDownIcon
          color={colors.muted}
          size={20}
          strokeWidth={typography.iconStrokeWidth}
        />
      </Pressable>
      <Text style={styles.fieldHelper}>{tc(helper)}</Text>
    </View>
  );
}

// Outlined date field — the label always floats (the field always shows a dd/mm/yyyy slot,
// web shrink). Wraps the shared BirthDateField (browser <input type="date"> / native picker).
function MissingOrdersDateField({
  helper,
  label,
  onChange,
  readOnly,
  required,
  value,
}: {
  helper: string;
  label: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  required?: boolean;
  value: string;
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  const labelText = `${tc(label)}${required ? " *" : ""}`;
  return (
    <View style={styles.fieldGroup}>
      <View style={[styles.inputBox, focused ? styles.inputBoxFocused : null]}>
        <Text
          style={[styles.floatLabel, focused ? styles.floatLabelFocused : null]}
        >
          {labelText}
        </Text>
        {/*
          #1433 — a PURCHASE date, not a birthdate. This shares the component
          with the profile and age-verification screens, whose 2000-01-01
          default meant this picker opened ~26 years ago (1 Jan BE 2543 in the
          Thai calendar) and the member had to page forward through hundreds of
          months. Opens on today and refuses anything outside the claim window
          the API enforces on submission.
        */}
        <BirthDateField
          accessibilityLabel={tc(label)}
          defaultDate={new Date()}
          editable={!readOnly}
          maxToday
          minDate={earliestClaimablePurchaseDate()}
          onBlur={() => setFocused(false)}
          onChange={onChange}
          onFocus={() => setFocused(true)}
          value={value}
        />
      </View>
      <Text style={styles.fieldHelper}>{tc(helper)}</Text>
    </View>
  );
}

// Dashed attachment uploader (web parity): label* + hint + an outlined "Add images" button.
// #1861 slice 3 — `rejection` marks the ONE chip the server's 400 named. With
// it null (flag off, no failure, unparseable failure) the rendered tree is
// byte-identical to the shipped one.
function MissingOrdersAttachmentField({
  attachments,
  disabled = false,
  helper,
  label,
  onAdd,
  onRemove,
  rejection = null,
}: {
  attachments: readonly MissingOrderImage[];
  /** While a claim sends, its receipts can be neither added nor removed. */
  disabled?: boolean;
  helper: string;
  label: string;
  onAdd: (images: MissingOrderImage[]) => void;
  onRemove: (id: string) => void;
  rejection?: MissingOrderEvidenceRejection | null;
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  return (
    <View style={styles.attachmentBox}>
      <Text style={styles.attachmentLabel}>
        {tc(label)} <Text style={styles.attachmentRequired}>*</Text>
      </Text>
      <Text style={styles.attachmentHint}>{tc(helper)}</Text>
      <Pressable
        accessibilityLabel={tc("Add images")}
        accessibilityRole="button"
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={8}
        onPress={() => pickMissingOrderImages(onAdd)}
        style={[
          styles.attachmentButton,
          disabled ? styles.disabledButton : null,
        ]}
      >
        <ImageIcon
          color={colors.primaryDark}
          size={20}
          strokeWidth={typography.iconStrokeWidth}
        />
        <Text style={styles.attachmentButtonText}>{tc("Add images")}</Text>
      </Pressable>
      {attachments.length > 0 ? (
        <View style={styles.attachmentChips}>
          {attachments.map((image) => {
            const failed =
              rejection !== null && rejection.file === image.name;
            const chipBody = (
              <>
                {image.uri ? (
                  <Image
                    alt=""
                    resizeMode="cover"
                    source={{ uri: image.uri }}
                    style={styles.attachmentThumb}
                  />
                ) : null}
                <Text numberOfLines={1} style={styles.attachmentChipName}>
                  {image.name}
                </Text>
                {/* The shipped 24pt remove control — on a failed chip it IS
                    the recovery: removing the named file lets Try again
                    re-submit the remaining ones. */}
                <Pressable
                  accessibilityLabel={`${tc("Remove")} ${image.name}`}
                  accessibilityRole="button"
                  accessibilityState={{ disabled }}
                  disabled={disabled}
                  hitSlop={TAP_TARGET_HIT_SLOP}
                  onPress={() => onRemove(image.id)}
                  style={styles.attachmentRemove}
                >
                  <Text style={styles.attachmentRemoveText}>×</Text>
                </Pressable>
              </>
            );
            if (!failed) {
              return (
                <View key={image.id} style={styles.attachmentChip}>
                  {chipBody}
                </View>
              );
            }
            // Theme tokens only (colors.danger exists in both palettes, so the
            // dark pair holds by construction) and no animation — the mark is
            // static state, reduced-motion safe by having no motion at all.
            const reasonCopy = tc(
              formatMissingOrderEvidenceRejectionReason(rejection.reason),
            );
            return (
              <View key={image.id} style={styles.attachmentChipFailedGroup}>
                <View
                  style={[styles.attachmentChip, styles.attachmentChipFailed]}
                >
                  {chipBody}
                </View>
                <Text
                  accessibilityLabel={`${image.name}: ${reasonCopy}`}
                  style={styles.attachmentChipReason}
                >
                  {reasonCopy}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

/** Claims per page. Matches the ten the list has always fetched. */
const MISSING_ORDER_CLAIMS_PER_PAGE = 10;

/**
 * Summary beside the page buttons. One template, not concatenated fragments, so a
 * translator controls the whole phrase — see WALLET_TX_PAGE_SUMMARY_TEMPLATE.
 */
const MISSING_ORDER_PAGE_SUMMARY_TEMPLATE =
  "Page {page} of {pageCount} · {total} claims";

function MissingOrdersClaimHistory({ guide }: { guide?: MissingGuideShell }) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const tc = useCopy();
  const env = getMobileEnv();
  const session = useMobileSessionSnapshot();
  const requestIdentity = useMemo(
    () => resolveMobileSessionIdentity(session),
    [session?._id, session?.access_token],
  );

  /*
   * Founder call 2026-08-14: the same Search / Date Range / Status toolbar the wallet
   * carries.
   *
   * Every one of these travels to the API rather than filtering the fetched page. The
   * list is paginated by the server, so filtering here would search ten claims out of
   * fifty-two — and tell a member with twelve rejected claims that they have none.
   */
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState(MISSING_ORDER_STATUS_ANY);
  const [dateDays, setDateDays] = useState(0);
  const [page, setPage] = useState(1);

  // Bounded from TODAY, not from the newest claim: "last 30 days" is a promise about the
  // calendar. Anchoring it to the newest row (as the wallet does with rows it already
  // holds) would silently widen the window for a member whose last claim was in March.
  const dateFrom = useMemo(
    () => (dateDays > 0 ? isoDateDaysAgo(dateDays) : undefined),
    [dateDays],
  );

  const filters = { dateFrom, page, search: search.trim(), status: statusFilter };

  /*
   * Any filter change sends the member back to page 1. Without it, a search matching four
   * claims is requested at page 2, comes back empty, and reads as "your search found
   * nothing" — the same class of bug #1340 fixed on the wallet.
   */
  const applyFilter = (mutate: () => void) => {
    mutate();
    setPage(1);
  };

  // #1864 — the bar owns no filter state (by design), so the reset closure lives
  // here with the three states it clears. All three, not just search: a
  // clear-filters button that leaves a member on an empty "Rejected · last 7
  // days" view did nothing visible.
  const clearFilters = () =>
    applyFilter(() => {
      setSearch("");
      setStatusFilter(MISSING_ORDER_STATUS_ANY);
      setDateDays(0);
    });

  const enabled =
    env.accountDataSource === "backend" &&
    Boolean(env.apiUrl) &&
    Boolean(requestIdentity) &&
    Boolean(
      requestIdentity &&
      resolveMissingOrderHistoryQueryKey(env.apiUrl, requestIdentity)[2] !==
        "anon",
    );
  const query = useQuery({
    enabled,
    // `placeholderData` keeps the previous page on screen while the next one loads, so
    // paging or filtering does not blank the list and bounce the page height.
    placeholderData: (previous) => previous,
    queryFn: () =>
      listMissingOrders({
        ...filters,
        apiUrl: env.apiUrl,
        limit: MISSING_ORDER_CLAIMS_PER_PAGE,
        requestIdentity: requestIdentity!,
      }),
    // The filters are IN the key. React Query serves a cached result whenever the key
    // matches, so a key without them would re-render the same page when the member picked
    // "Rejected" — the filter appearing to do nothing, with no error anywhere.
    queryKey: requestIdentity
      ? resolveMissingOrderHistoryQueryKey(env.apiUrl, requestIdentity, filters)
      : ["missing-orders", env.apiUrl, "anon"],
    retry: false,
  });
  // Pull to refresh on the picked page: the same page and filters, read again.
  const pull = usePullToRefresh(() => (enabled ? query.refetch() : undefined));

  if (guide) {
    const guideFiltered =
      search.trim() !== "" || statusFilter !== MISSING_ORDER_STATUS_ANY;
    return (
      <MissingClaimsWithChat
        claims={enabled ? (query.data?.data ?? []) : []}
        errorMessage={query.isError ? tc(formatMissingOrderApiError(query.error)) : ""}
        filter={statusFilter}
        filtered={guideFiltered}
        onBack={guide.onBack}
        onClearFilters={clearFilters}
        onFilter={(value) => applyFilter(() => setStatusFilter(value))}
        onPage={(next) => setPage(Math.min(Math.max(next, 1), query.data?.totalPages ?? 1))}
        onRefresh={pull.onRefresh}
        onRetry={() => void query.refetch()}
        onSearch={(next) => applyFilter(() => setSearch(next))}
        onSection={guide.onSection}
        page={page}
        pageCount={query.data?.totalPages ?? 1}
        refreshing={pull.refreshing}
        search={search}
        status={!enabled ? "ready" : query.isPending ? "loading" : query.isError ? "error" : "ready"}
        total={query.data?.total ?? 0}
      />
    );
  }

  if (!enabled) return null;

  const claims = query.data?.data ?? [];
  const total = query.data?.total ?? 0;
  const pageCount = query.data?.totalPages ?? 1;
  // A member who has narrowed the list needs a different answer from one who has never
  // filed a claim. "No claims yet" would be a lie to someone with fifty-two and a typo.
  const isFiltered =
    search.trim() !== "" || statusFilter !== MISSING_ORDER_STATUS_ANY || dateDays > 0;

  const statusOptions: ListFilterOption[] = [
    { label: tc("All statuses"), value: MISSING_ORDER_STATUS_ANY },
    // #3115: one choice per status the member reads (the API filters each).
    { label: tc(formatMissingOrderStatus("pending")), value: "pending" },
    { label: tc(formatMissingOrderStatus("under_review")), value: "under_review" },
    { label: tc(formatMissingOrderStatus("approved")), value: "approved" },
    { label: tc(formatMissingOrderStatus("rejected")), value: "rejected" },
  ];
  // Strings because ListFilterBar takes one value type for all filters; converted back to
  // the number this state actually holds in `onSelect`.
  const dateOptions: ListFilterOption[] = [
    { label: tc("All time"), value: "0" },
    { label: tc("Last 7 days"), value: "7" },
    { label: tc("Last 30 days"), value: "30" },
  ];
  // Unfiltered, the pill names the FILTER ("Status"), not the non-choice ("All statuses")
  // — same as the wallet. A pill reading "All statuses" looks like a selection has been
  // made, so the member cannot tell at a glance whether the list is narrowed.
  const statusPillLabel =
    statusFilter === MISSING_ORDER_STATUS_ANY
      ? tc("Status")
      : (statusOptions.find((option) => option.value === statusFilter)?.label ??
        tc("Status"));
  const datePillLabel =
    dateDays === 0
      ? tc("Date Range")
      : (dateOptions.find((option) => option.value === String(dateDays))
          ?.label ?? tc("Date Range"));

  return (
    <View style={styles.claimHistoryPanel}>
      <View style={styles.claimHistoryHeader}>
        <Text style={styles.claimHistoryTitle}>
          {tc("Your missing conversions")}
        </Text>
        <Text style={styles.claimHistoryIntro}>
          {tc(
            "Track the support status of claims submitted from your account.",
          )}
        </Text>
      </View>
      <ListFilterBar
        filters={[
          {
            icon: "calendar",
            id: "date",
            onSelect: (value) => applyFilter(() => setDateDays(Number(value))),
            options: dateOptions,
            pillLabel: datePillLabel,
            selectedValue: String(dateDays),
            title: tc("Date Range"),
          },
          {
            icon: "status",
            id: "status",
            onSelect: (value) => applyFilter(() => setStatusFilter(value)),
            options: statusOptions,
            pillLabel: statusPillLabel,
            selectedValue: statusFilter,
            title: tc("Status"),
          },
        ]}
        onSearchChange={(next) => applyFilter(() => setSearch(next))}
        searchValue={search}
      />
      {/* #1864 — CustomerRouteState renders title/body VERBATIM, so raw English
          here bypassed the catalog even where the Thai already existed
          (missingOrderNoClaimsMatch/-Body were authored and never wired).
          Every literal below goes through tc(). */}
      {query.isPending ? (
        <CustomerRouteState
          body={tc("Fetching your latest submitted claims.")}
          embedded
          title={tc("Loading missing conversions")}
          variant="loading"
        />
      ) : query.isError ? (
        <CustomerRouteState
          action={{
            accessibilityLabel: tc("Retry claim history"),
            label: tc("Try again"),
            onPress: () => void query.refetch(),
          }}
          body={formatMissingOrderApiError(query.error)}
          embedded
          title={tc("We could not load missing conversions")}
          variant="error"
        />
      ) : claims.length === 0 ? (
        <CustomerRouteState
          action={
            isFiltered
              ? { label: tc("Clear filters"), onPress: clearFilters }
              : undefined
          }
          body={
            isFiltered
              ? tc("Try a different word, status or date range.")
              : tc("Claims you submit will appear here with their review status.")
          }
          embedded
          reason={isFiltered ? "no-results" : "zero"}
          title={
            isFiltered ? tc("No claims match") : tc("No missing conversions yet")
          }
          variant="empty"
        />
      ) : (
        <View style={styles.claimHistoryList}>
          {claims.map((claim) => (
            <MissingOrderClaimCard claim={claim} key={claim.id} />
          ))}
        </View>
      )}
      {/* Hidden for a single page: a "Page 1 of 1" toolbar is pure noise, and the empty
          state already explains an empty result (#1420). */}
      {pageCount > 1 ? (
        <ListPagination
          accessibilityLabel={tc("Claim pages")}
          onChangePage={(next) => setPage(Math.min(Math.max(next, 1), pageCount))}
          page={page}
          pageCount={pageCount}
          placement="bottom"
          summaryTemplate={MISSING_ORDER_PAGE_SUMMARY_TEMPLATE}
          testIDPrefix="missing-order-claims-pagination"
          total={total}
        />
      ) : null}
    </View>
  );
}

/**
 * `YYYY-MM-DD`, N days before today, in LOCAL time.
 *
 * Local rather than UTC because the member picked "last 7 days" against the calendar on
 * their own phone; `toISOString()` would shift the boundary by up to a day for anyone
 * east of UTC — which is everyone in Thailand, and always in the direction that drops
 * their most recent claim.
 */
function isoDateDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function MissingOrderClaimCard({
  claim,
}: {
  claim: CustomerMissingOrderClaim;
}) {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const { colors } = useTheme();
  const tc = useCopy();
  const toast = useToast();

  /*
   * The order ID is what a member has to quote to support, so it is copyable (founder call
   * 2026-08-14). Routed through the shared `copyToClipboard` rather than
   * navigator.clipboard, which is a silent no-op on native.
   */
  const copyOrderId = async () => {
    const copied = await copyToClipboard(claim.orderId);
    toast.show(
      tc(
        copied
          ? webMissingOrdersPage.claimOrderIdCopiedToast
          : webProfileHeroCard.copyFailedToast,
      ),
    );
    if (copied) playHaptic("valueCopied");
  };

  const handleLongPressOrderId = () => {
    playHaptic("longPressMenu");
    void copyOrderId();
  };

  const handleOrderIdAccessibilityAction = (event: {
    nativeEvent: { actionName: string };
  }) => {
    if (event.nativeEvent.actionName === "copy") {
      void copyOrderId();
    }
  };

  const copyAction = [
    {
      name: "copy",
      label: tc(webMissingOrdersPage.claimOrderIdCopyAria),
    },
  ] as const;

  return (
    <View style={styles.claimCard}>
      <View style={styles.claimCardHeader}>
        <View style={styles.claimCardIdentity}>
          <Text style={styles.claimMerchant}>
            {claim.merchantName || tc("Merchant")}
          </Text>
          <View style={styles.claimOrderIdRow}>
            <Pressable
              accessibilityActions={copyAction}
              accessibilityLabel={claim.orderId}
              onAccessibilityAction={handleOrderIdAccessibilityAction}
              onLongPress={handleLongPressOrderId}
              style={styles.claimOrderIdPressable}
            >
              <Text numberOfLines={1} style={styles.claimOrderId}>
                {claim.orderId}
              </Text>
            </Pressable>
            <Pressable
              accessibilityActions={copyAction}
              accessibilityLabel={tc(webMissingOrdersPage.claimOrderIdCopyAria)}
              accessibilityRole="button"
              hitSlop={10}
              onAccessibilityAction={handleOrderIdAccessibilityAction}
              onLongPress={handleLongPressOrderId}
              onPress={() => void copyOrderId()}
              style={styles.claimOrderIdCopyButton}
            >
              <CopyIcon
                color={colors.muted}
                size={14}
                strokeWidth={typography.iconStrokeWidth}
              />
            </Pressable>
          </View>
        </View>
        <StatusPill
          label={tc(formatMissingOrderStatus(claim.status))}
          tone={MISSING_ORDER_STATUS_TONE[claim.status]}
        />
      </View>
      {/* Date leads, amount trails — founder call 2026-08-14. */}
      <View style={styles.claimMetaRow}>
        <Text style={styles.claimMetaText}>
          {claim.purchaseDate.slice(0, 10)}
        </Text>
        <Text style={styles.claimMetaText}>
          {/* #3106: cut to 2 decimals, never rounded. */}
          {cutMoney2(claim.orderAmount).toLocaleString("en-US", {
            maximumFractionDigits: 2,
          })}{" "}
          {claim.currency}
        </Text>
      </View>
    </View>
  );
}

function MissingOrdersQuickCards() {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const tc = useCopy();
  const router = useRouter();
  const [openGuideUrl, setOpenGuideUrl] = useState<string | null>(null);

  return (
    <View style={styles.quickCardsGrid}>
      {/* #1435 — support belongs AFTER the submission, not inside it: a member reading
          top-to-bottom reaches Submit claim as the last thing in the form, and finds the
          LINE fallback only once submitting is behind them.
          2026-08-14 — it now leads this group rather than standing alone above it. All
          three are the same card, so sitting them in one container gives them one gap;
          apart, the page showed identical cards in two different rhythms. */}
      <ContactSupportSection />
      {SHORTCUT_CARD_TOPICS.map((card) => (
        <ShortcutCard
          accessibilityLabel={`${tc(card.title)} ${tc(card.accent)}`}
          accent={tc(card.accent)}
          art={
            <Image
              accessibilityIgnoresInvertColors
              // Decorative: the card's own label already names it, so a screen reader
              // should not sit through the picture as well.
              alt=""
              resizeMode="contain"
              source={SHORTCUT_CARD_ART[card.icon]}
              style={styles.shortcutCardArt}
            />
          }
          key={card.accent}
          onPress={() => {
            const route = SHORTCUT_CARD_ROUTES[card.icon];
            if (route) {
              router.push(route);
              return;
            }
            setOpenGuideUrl(SHORTCUT_CARD_GUIDE_LINKS[card.icon]);
          }}
          title={tc(card.title)}
        />
      ))}
      {openGuideUrl ? (
        <LearnCenterViewer onClose={() => setOpenGuideUrl(null)} url={openGuideUrl} />
      ) : null}
    </View>
  );
}

function MissingOrdersFaqSection() {
  const styles = useThemedStyles(createMissingOrdersScreenStyles);
  const tc = useCopy();
  return (
    <View style={styles.faqSection}>
      <Text style={styles.faqTitle}>{tc(webMissingOrdersPage.faqTitle)}</Text>
      <CustomerFaqAccordion items={webMissingOrdersPage.faqs} />
    </View>
  );
}

function createMissingOrdersScreenStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /*
     * The page's own inner rhythm, handed to ProfileSubPageFrame as `contentStyle`. The
     * frame appends its bottom clearance after this, so the last FAQ row cannot end up
     * under the nav pill.
     */
    /*
     * #1432 — layout only, no chrome.
     *
     * This used to repeat `surface` exactly (same card colour, same 1px border,
     * same 24 radius) one level inside it, so the form read as a card drawn on
     * an identical card. Dropping the frame removes a whole nesting level
     * without moving a single field.
     *
     * And with the chrome gone, its padding had nothing left to space away from: the
     * frame already insets the page by 16, so a second 16 here put the form at 32 and
     * made it narrower than every other page. Removed on 2026-08-14 (founder call — page
     * padding is applied once, by the frame) and pinned by `subpage-content-rhythm`.
     */
    formPanel: {
      gap: 18,
    },
    /**
     * The page title + intro, now above the sub-section tabs. Keeps the spacing the
     * form header gave them, so only their position changed.
     */
    pageHeaderCopy: {
      gap: 6,
    },
    formTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 22,
      fontWeight: "600",
      lineHeight: 30,
    },
    formIntro: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    disabledButton: {
      borderColor: "rgba(152, 152, 152, 0.45)",
    },
    /**
     * Red text button (founder call 2026-08-14). Underlined because that is this app's
     * text-button shape; red because clearing is destructive. Self-aligned so it hugs the
     * description above it rather than stretching the section width.
     */
    clearDataButton: {
      alignSelf: "flex-start",
      paddingVertical: 2,
    },
    clearDataText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "500",
      textDecorationLine: "underline",
    },
    /** Fills the shortcut card's artwork slot; the slot itself holds the proportions. */
    shortcutCardArt: {
      height: "100%",
      width: "100%",
    },
    /**
     * Design A's soft mint panel — a notice, not a card, so it reads as guidance sitting
     * on the sheet rather than a second form.
     */
    submitNotice: {
      backgroundColor: pickThemed(colors, "#F3FCF9", colors.primarySoft),
      borderRadius: radii.md,
      gap: 10,
      padding: 16,
    },
    /** Plain text, no glyph — the founder dropped design A's header icon. */
    submitNoticeHeader: {
      marginBottom: 2,
    },
    submitNoticeTitle: {
      color: pickThemed(colors, colors.accent, colors.primaryDark),
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: "600",
    },
    submitNoticeRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 10,
    },
    /**
     * `ink`, not the design's original `textSoft`. Measured on this panel's fill,
     * textSoft is 2.76:1 in light and 2.55:1 in dark — both under the 4.5:1 body text
     * needs — against ink's 10.7:1 and 10.2:1. Pinned by `missing-orders-sections`.
     */
    submitNoticeText: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: 20,
    },
    /**
     * The claim form as ONE framed section (founder call 2026-08-14) — the two field
     * groups, the rules bullets and the submit row inside a single card.
     *
     * Shape is READ from `claimHistoryPanel` rather than re-typed, so the page's two
     * cards cannot drift into two nearly-matching card languages.
     *
     * This does not reopen #1432, which removed a card that duplicated the page's own
     * surface: since the page adopted the locked sub-page layout, the surface IS the
     * sheet, so this is the page's first card rather than a card on an identical card.
     */
    formCard: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: 16,
      padding: 16,
    },
    sectionStack: {
      gap: 16,
    },
    /*
     * #1432 — a group, not a frame. The fill + border + radius made this a third
     * card (surface > formPanel > formSection > field box). Sections now read as
     * groups separated by a rule, which leaves exactly one container and one
     * nested element: the surface and the field boxes.
     */
    formSection: {
      gap: 14,
    },
    formSectionDivided: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      paddingTop: 18,
    },
    sectionHeader: {
      gap: 5,
    },
    /**
     * Matched to Personal Information's panel heading — `infoTitle` in ProfileInfoPanel,
     * 24/500 (founder call 2026-08-14). Both of this page's section headings take it: they
     * are siblings, and one at 24 beside one at 16 would read as a mistake.
     */
    sectionTitle: sectionHeaderStyle(colors),
    sectionHelp: {
      color: "#656565",
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    fieldStack: {
      gap: 16,
    },
    fieldGroup: {
      gap: 6,
    },
    /*
     * The app's default text box — shape taken from Personal Information's `inputBox`
     * (founder call 2026-08-14, pinned by `mobile-input-box-parity`). This screen was the
     * first to adopt it, from its own 56/8/1px box.
     *
     * Shape only: the fill and edge COLOUR stay this screen's own, because the default is
     * locked on shapes, not colour.
     */
    inputBox: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 1.5,
      flexDirection: "row",
      gap: 8,
      minHeight: 44,
      paddingHorizontal: 16,
      position: "relative",
    },
    inputBoxMultiline: {
      alignItems: "flex-start",
      minHeight: 92,
      paddingVertical: 10,
    },
    inputBoxFocused: {
      borderColor: colors.primary,
    },
    floatLabel: {
      backgroundColor: colors.card,
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      left: 8,
      paddingHorizontal: 4,
      position: "absolute",
      top: -8,
      zIndex: 1,
    },
    floatLabelFocused: {
      color: colors.primaryDark,
    },
    fieldInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.label,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 0,
    },
    fieldInputMultiline: {
      minHeight: 64,
      paddingTop: 4,
      textAlignVertical: "top",
    },
    fieldPlaceholder: {
      // Same hint token as a real TextInput: this Text is the dropdown's
      // stand-in placeholder and sits beside real fields on the same form.
      color: colors.placeholder,
    },
    eyeButton: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 32,
      minWidth: 32,
      outlineColor: "transparent",
      outlineWidth: 0,
    },
    attachmentBox: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 12,
      borderStyle: "dashed",
      borderWidth: 1,
      gap: 8,
      padding: 14,
    },
    attachmentLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    attachmentRequired: {
      color: colors.danger,
    },
    attachmentHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 17,
    },
    attachmentButton: {
      alignItems: "center",
      alignSelf: "flex-start",
      // main took the hardcoded #00CC99 to the theme token (#1875); this branch made
      // the control a pill. Both are right, so both survive the rebase.
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1.5,
      flexDirection: "row",
      gap: 8,
      minHeight: 44,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 16,
    },
    attachmentButtonText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
    },
    dropdownRoot: {
      alignItems: "center",
      flex: 1,
      justifyContent: "center",
      padding: 24,
    },
    dropdownBackdrop: {
      backgroundColor: "rgba(0, 0, 0, 0.35)",
      bottom: 0,
      left: 0,
      outlineColor: "transparent",
      outlineWidth: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    dropdownMenu: {
      backgroundColor: colors.card,
      borderRadius: 16,
      boxShadow: shadows.cardCss,
      maxWidth: 360,
      padding: 8,
      width: "100%",
    },
    dropdownTitle: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    dropdownOption: {
      alignItems: "center",
      borderRadius: 10,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 12,
    },
    dropdownOptionText: {
      color: colors.ink,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 17,
    },
    dropdownOptionTextSelected: {
      color: colors.primaryDark,
      fontWeight: "700",
    },
    // #1093 — combobox chrome: search row above the option list, plus the
    // retired-brand hint and the no-match message.
    dropdownSearchRow: {
      alignItems: "center",
      backgroundColor: colors.field,
      borderRadius: 10,
      flexDirection: "row",
      gap: 8,
      marginBottom: 6,
      minHeight: 44,
      paddingHorizontal: 12,
    },
    dropdownSearchInput: {
      backgroundColor: "transparent",
      borderWidth: 0,
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.label,
      minWidth: 0,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingVertical: 8,
    },
    dropdownOptionHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      marginLeft: "auto",
      paddingLeft: 8,
    },
    dropdownEmptyText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    fieldHelper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 16,
    },
    submitError: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      fontWeight: "600",
      lineHeight: 18,
    },
    submitErrorBlock: {
      gap: 4,
    },
    /**
     * Painted MINIMUM_TAP_TARGET boxes (#1749): on web the painted box IS the
     * tap target — hitSlop alone reaches 44 only on native. Both text controls
     * below share the app's underlined text-button shape.
     */
    submitRetryButton: {
      alignSelf: "flex-start",
      justifyContent: "center",
      minHeight: MINIMUM_TAP_TARGET,
    },
    submitRetryButtonDisabled: {
      opacity: 0.58,
    },
    submitRetryText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "600",
      textDecorationLine: "underline",
    },
    uploadProgressBlock: {
      gap: 6,
    },
    uploadProgressTrack: {
      backgroundColor: colors.border,
      borderRadius: 999,
      height: 8,
      overflow: "hidden",
    },
    uploadProgressFill: {
      backgroundColor: colors.primary,
      borderRadius: 999,
      height: "100%",
    },
    uploadProgressMetaRow: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    uploadProgressLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    uploadCancelButton: {
      alignSelf: "flex-start",
      justifyContent: "center",
      minHeight: MINIMUM_TAP_TARGET,
    },
    uploadCancelText: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "500",
      textDecorationLine: "underline",
    },
    formFooter: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "column",
      gap: 10,
      paddingTop: 16,
    },
    formFooterDesktop: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "flex-end",
    },
    submitButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 999,
      justifyContent: "center",
      minHeight: 48,
      paddingHorizontal: 24,
    },
    submitButtonDesktop: {
      minWidth: 200,
    },
    submitButtonDisabled: {
      opacity: 0.58,
    },
    submitButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    /**
     * No fill, border or padding of its own (founder call 2026-08-14).
     *
     * It used to be a bordered, padded card INSIDE the page sheet — a card within a card,
     * the one shape the sub-page layout uses nowhere else. The sheet already supplies the
     * surface and the 16pt gutter; only the rhythm between the header, the toolbar, the
     * list and the page buttons belongs here.
     */
    claimHistoryPanel: {
      gap: 16,
    },
    claimHistoryHeader: {
      gap: 4,
    },
    /**
     * The same heading as the form section's — it is the other sub-section's heading, and
     * one at 20/700 beside one at 24/500 read as two different kinds of title.
     */
    claimHistoryTitle: sectionHeaderStyle(colors),
    claimHistoryIntro: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 19,
    },
    claimHistoryList: {
      gap: 10,
    },
    claimCard: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      gap: 10,
      padding: 14,
    },
    claimCardHeader: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
    },
    claimCardIdentity: {
      flex: 1,
      /**
       * The same gap the card puts between its rows — the merchant, the order id and the
       * date/amount row are three stacked lines, and 3 here against the card's 10 read as
       * two rhythms in one card (founder call 2026-08-14).
       */
      gap: 10,
    },
    claimMerchant: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    claimOrderIdRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 4,
      minWidth: 0,
    },
    claimOrderIdPressable: {
      flexShrink: 1,
      minWidth: 0,
    },
    /** Fitted to the 14px glyph, the same as the app's other copy buttons. */
    claimOrderIdCopyButton: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 24,
      minWidth: 24,
    },
    claimOrderId: {
      color: colors.muted,
      // Shrinks beside the copy button rather than pushing it off the row.
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 13,
      minWidth: 0,
    },
    claimMetaRow: {
      flexDirection: "row",
      gap: 12,
      justifyContent: "space-between",
    },
    claimMetaText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
    },
    quickCardsGrid: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
    },
    faqSection: {
      alignItems: "center",
      gap: 14,
      width: "100%",
    },
    faqTitle: sectionHeaderStyle(colors, {
      textAlign: "center",
    }),
    faqChevronOpen: {
      transform: [{ rotate: "180deg" }],
    },
    dropdownAnchoredMenu: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      boxShadow: shadows.cardCss,
      maxHeight: 320,
      overflow: "hidden",
      padding: 6,
      position: "absolute",
    },
    dropdownScroll: {
      flexGrow: 0,
    },
    dropdownMenuFallback: {
      left: 16,
      right: 16,
      top: 140,
    },
    attachmentChips: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 8,
      marginTop: 4,
    },
    attachmentChip: {
      alignItems: "center",
      backgroundColor: colors.background,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      flexDirection: "row",
      gap: 6,
      maxWidth: "100%",
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    attachmentThumb: {
      borderRadius: 6,
      height: 28,
      width: 28,
    },
    attachmentChipName: {
      color: colors.ink,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 13,
    },
    // #1861: the PAINTED box meets the 24pt WCAG 2.5.8 floor. react-native-web
    // ignores hitSlop (theme/tapTarget.ts:8-10), so 18x18 + hitSlop was an 18px
    // target on web no matter what the props said.
    attachmentRemove: {
      alignItems: "center",
      height: MINIMUM_TAP_TARGET,
      justifyContent: "center",
      width: MINIMUM_TAP_TARGET,
    },
    attachmentRemoveText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 18,
    },
    // #1861 slice 3 — the failed chip's mark: danger accents from the theme
    // tokens (both palettes define `danger`, so dark mode pairs by
    // construction), the mapped reason beneath. Static styles only — no new
    // animation, nothing for reduced motion to reduce.
    attachmentChipFailed: {
      borderColor: colors.danger,
    },
    attachmentChipFailedGroup: {
      gap: 4,
      maxWidth: "100%",
    },
    attachmentChipReason: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 16,
    },
    successRoot: {
      alignItems: "center",
      backgroundColor: "rgba(0, 0, 0, 0.45)",
      flex: 1,
      justifyContent: "center",
      padding: 24,
    },
    successCard: {
      alignItems: "center",
      backgroundColor: colors.card,
      borderRadius: 24,
      gap: 16,
      maxWidth: 420,
      paddingHorizontal: 24,
      paddingVertical: 32,
      width: "100%",
    },
    successBadge: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 44,
      height: 88,
      justifyContent: "center",
      width: 88,
    },
    successTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 28,
      fontWeight: "700",
      lineHeight: 32,
      textAlign: "center",
    },
    successBody: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 22,
      maxWidth: 360,
      textAlign: "center",
    },
    successActions: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 12,
      justifyContent: "center",
      marginTop: 4,
    },
    successOutlineButton: {
      alignItems: "center",
      borderColor: colors.primary,
      borderRadius: 999,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: 52,
      minWidth: 150,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 20,
    },
    successOutlineButtonText: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
    successPrimaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 999,
      justifyContent: "center",
      minHeight: 52,
      minWidth: 150,
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 20,
    },
    successPrimaryButtonText: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "600",
    },
  });
}
