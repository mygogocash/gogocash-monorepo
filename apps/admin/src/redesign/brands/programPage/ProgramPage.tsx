"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useCallback, useId, useState } from "react";

import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { useProgrammeRules } from "@/lib/api/programmeRulesApi";
import {
  CASHBACK_ALLOWED_SWITCH_ON_REASON,
  CASHBACK_NOT_ALLOWED_SWITCH_ON_REASON,
  cashbackAllowedAnswer,
} from "@/lib/cashbackAllowed";
import { fetcher } from "@/lib/axios/client";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { getOfferDisplayName } from "@/lib/offerDisplay";
import { offerTermsHistoryKey } from "@/lib/offerTermsHistory";
import { isSuperadminApiRole, meetsApiRoleFloor } from "@/lib/rbac/roles";
import type { Offer } from "@/types/api";

import { FramePageCrumbs } from "../../frame/pageCrumbs";
import PageHeader from "../../PageHeader";
import { ButtonLink } from "../../ui/Button";
import StatusPill from "../../ui/StatusPill";
import type { StatusName } from "../../ui/statusTones";
import BrandLogo from "../BrandLogo";
import ChangeHistory from "../ChangeHistory";
import { Toast, type ToastMessage } from "../parts";
import StateBox from "../StateBox";
import { brandViewFor } from "./brandView";
import CashbackSection from "./CashbackSection";
import CashbackTermsHistory from "./CashbackTermsHistory";
import CompetitorSection from "./CompetitorSection";
import { liveBody } from "./fields";
import PartnerCurrencySection from "./PartnerCurrencySection";
import PartnerLinkSection from "./PartnerLinkSection";
import { patchOffer } from "./patchOffer";
import ReviewSection from "./ReviewSection";
import RulesSection from "./RulesSection";
import {
  SECTION_FEE_FAILED,
  SECTION_FEE_LOADING,
  SECTION_REFRESHING,
  type SectionEdit,
} from "./SectionActions";
import TermsSection from "./TermsSection";
import TrackingPeriodSection from "./TrackingPeriodSection";

type SectionKey =
  | "currency"
  | "link"
  | "cashback"
  | "upsize"
  | "competitor"
  | "tracking"
  | "terms"
  | "rules";

/**
 * #5525: what the page says when Try again gets Fee Structure's answer.
 * Without it Cashback's Edit just turns on and the line offering Try again
 * goes away, and a screen reader hears nothing (skill rule 8).
 */
const FEE_STRUCTURE_LOADED = "Fee structure loaded.";

/**
 * #5526: why the Live switch is locked when the rules block it but their
 * answer carries no reason to show, so a locked switch always says why.
 */
const PROGRAM_RULES_SWITCH_ON_REASON = "Program rules block switching this on.";
/**
 * #5526: where this page changes a No (the Program rules save also stores the
 * answer). Said only once the rules have loaded, since that section has no
 * Edit while they are loading, failed or unusable.
 */
const CHANGE_IN_PROGRAM_RULES = "Change it in Program rules.";

function headerStatus(offer: Offer): StatusName {
  if (offer.status === "pending_review") return "Waiting for review";
  if (offer.status === "rejected" || offer.disabled) return "Inactive";
  return "Live";
}

/**
 * One program (redesign Page 6, #3513). Called from the existing
 * /brands/[id] route when the brands design mix is on. Reads
 * GET /offer/admin/:id and saves with PATCH /admin/update-offer/:id.
 */
export default function ProgramPage({ offerId }: { offerId: string }) {
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { apiRole, can, countrySet, isHq } = usePermissions();
  const {
    feePercent,
    isFallback: feeIsFallback,
    isPending: feePending,
    readFailed: feeReadFailed,
    readAgain: readFeeAgain,
  } = useSystemFeePercent();
  const [editing, setEditing] = useState<SectionKey | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const liveReasonId = useId();
  const closeToast = useCallback(() => setToast(null), []);

  const offerQuery = useQuery<Offer>({
    queryKey: ["getOffersDetailData", offerId],
    queryFn: () => fetcher(`/offer/admin/${offerId}`),
    enabled: Boolean(offerId),
  });
  const offer = offerQuery.data;
  const brandCountry = offer
    ? brandViewFor(offer, searchParams?.get("country"), countrySet, isHq)
    : "";
  const brandId = offer?.brand_id ?? "";
  const brandQuery = useQuery({
    queryKey: ["brand-pages", "page", brandId, brandCountry],
    queryFn: () => apiClient.getBrandPage(brandId, brandCountry),
    enabled: Boolean(brandId && brandCountry),
  });
  const rules = useProgrammeRules(offer?._id);

  const saved = (message: string) => {
    setEditing(null);
    setToast({ title: message });
    void queryClient.invalidateQueries({
      queryKey: ["getOffersDetailData", offerId],
    });
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
    void queryClient.invalidateQueries({ queryKey: ["brand-pages"] });
    // A save may have recorded a Max cap or member rate version: read the
    // history again, whatever Max cap and member rate the offer now shows.
    void queryClient.invalidateQueries({
      queryKey: offerTermsHistoryKey(offer?._id ?? offerId),
    });
  };

  if (offerQuery.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only">Loading the program</span>
        <span className="rounded-ggc-lg bg-ggc-subtle block h-14 w-2/3" />
        <span className="rounded-ggc-xl bg-ggc-subtle block h-48" />
      </div>
    );
  }
  if (offerQuery.isError || !offer) {
    return (
      <StateBox
        icon="warning"
        title="This program could not be loaded"
        alert
        action={
          <ButtonLink href="/brands" variant="secondary">
            Back to brands
          </ButtonLink>
        }
      >
        {getApiErrorMessage(offerQuery.error, "The link may be wrong.")}
      </StateBox>
    );
  }

  const canEdit = isSuperadminApiRole(apiRole);
  const canReview = meetsApiRoleFloor(apiRole, "approver", () =>
    can("brands:manage"),
  );
  // #5466: after a save the program is read again. Until that read lands
  // every Edit stays off, so no draft opens on the values the save replaced:
  // a Cashback draft opened on them could write the old fee mode and member
  // rate back.
  // #5512: Cashback also waits for Fee Structure. Its draft keeps the fee it
  // opens with (a stored 2.94 shown as 4.2 at the 30% fallback was saved as
  // 3.99 once a 5% fee landed), so opened while the fee loads it would show
  // and save every rate with the fallback instead of the real fee.
  // #5525: it stays off when that read failed, with Try again. A draft on the
  // 30% fallback held stored rates to the fallback limit, and when the real
  // fee is not 30% its advice steered the admin to a lower rate or to Manual.
  // A Try again that gets an answer says so in the toast, a status region.
  const retryFee = () => {
    void readFeeAgain().then((loaded) => {
      if (loaded) setToast({ title: FEE_STRUCTURE_LOADED });
    });
  };
  const blockedWhen = (
    otherOpen: boolean,
    needsFee = false,
  ): Pick<SectionEdit, "blocked" | "blockedReason" | "onReadFeeAgain"> =>
    otherOpen
      ? { blocked: true }
      : offerQuery.isFetching
        ? { blocked: true, blockedReason: SECTION_REFRESHING }
        : needsFee && feePending
          ? { blocked: true, blockedReason: SECTION_FEE_LOADING }
          : needsFee && feeReadFailed
            ? {
                blocked: true,
                blockedReason: SECTION_FEE_FAILED,
                onReadFeeAgain: retryFee,
              }
            : { blocked: false };
  const section = (key: SectionKey): SectionEdit => ({
    canEdit,
    open: editing === key,
    ...blockedWhen(editing !== null && editing !== key),
    onEdit: () => setEditing(key),
    onClose: () => setEditing(null),
    onSaved: saved,
  });
  const cashbackEdit: SectionEdit = {
    ...section("cashback"),
    ...blockedWhen(
      editing !== null && editing !== "cashback" && editing !== "upsize",
      true,
    ),
  };

  const name = getOfferDisplayName(offer, "Program");
  const brand = brandQuery.data;
  // #4537: the Primary is the first in the country's order; a program that
  // took over while the Primary cannot serve is "In use", not the Primary.
  const inUse = brand?.programmes.some(
    (program) => program.offer_id === offer._id && program.is_main,
  );
  const primary = brand?.program_order
    ? brand.program_order.primary_offer_id === offer._id
    : inUse;
  const brandHref = brand
    ? `/brands/brand/${brand.brand._id}/${brand.view}`
    : "";
  const answered = cashbackAllowedAnswer(offer.cashback_allowed);
  const rulesBlock = Boolean(
    rules.data?.status.prohibits_cashback || rules.data?.block,
  );
  const liveLocked = offer.disabled && (answered !== true || rulesBlock);
  // #5526: the rules' own reason first (recording them also stores the
  // cashback answer), then the answer, and never a locked switch with none.
  const liveReason =
    rules.data?.block?.message ||
    (answered === null
      ? CASHBACK_ALLOWED_SWITCH_ON_REASON
      : answered === false
        ? rules.data
          ? `${CASHBACK_NOT_ALLOWED_SWITCH_ON_REASON} ${CHANGE_IN_PROGRAM_RULES}`
          : CASHBACK_NOT_ALLOWED_SWITCH_ON_REASON
        : PROGRAM_RULES_SWITCH_ON_REASON);
  const showLive =
    canEdit && offer.status !== "pending_review" && offer.status !== "rejected";

  const toggleLive = async () => {
    if (liveLocked || liveBusy) return;
    setLiveBusy(true);
    setLiveError(null);
    try {
      await patchOffer(offer._id, liveBody(!offer.disabled));
      saved(offer.disabled ? `${name} is live` : `${name} is off`);
    } catch (failure) {
      setLiveError(
        getApiErrorMessage(failure, "The program could not be switched."),
      );
    } finally {
      setLiveBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <FramePageCrumbs crumbs={[name]} />
      <PageHeader
        title={name}
        icon="store"
        media={
          <BrandLogo
            name={name}
            logo={brand?.media.logo || offer.logo_desktop || offer.logo || ""}
          />
        }
        pills={
          <>
            <StatusPill status={headerStatus(offer)} />
            {/* #4537: "Main link" is now the Primary. */}
            {primary ? (
              <StatusPill label="Primary" tone="dark" />
            ) : inUse ? (
              <StatusPill label="In use" tone="neutral" />
            ) : null}
          </>
        }
        subtitle={
          brand ? (
            <>
              A program of {brand.brand.name}
              {offer.offer_id ? ` · offer ${offer.offer_id}` : ""}
              {offer.countries ? ` · ${offer.countries}` : ""}. Members see
              changes as soon as you save.{" "}
              <ButtonLink
                href={brandHref}
                variant="text"
                trailingIcon="chevronRight"
              >
                Open {brand.brand.name}
              </ButtonLink>
            </>
          ) : (
            `A program${offer.offer_id ? ` · offer ${offer.offer_id}` : ""}${
              offer.countries ? ` · ${offer.countries}` : ""
            }. Members see changes as soon as you save.`
          )
        }
        actions={
          showLive ? (
            <span className="flex flex-col items-end gap-1">
              <button
                type="button"
                role="switch"
                aria-checked={!offer.disabled}
                aria-label="Live"
                disabled={liveLocked || liveBusy}
                // #5526: a title alone is not reliably read, and a disabled
                // switch cannot take focus to show it (as Edit, #5512).
                title={liveLocked ? liveReason : undefined}
                aria-describedby={liveLocked ? liveReasonId : undefined}
                onClick={() => void toggleLive()}
                className={`rounded-ggc-pill focus-visible:outline-ggc-focus relative inline-flex h-6 w-10 items-center border-0 p-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed ${
                  offer.disabled ? "bg-ggc-line-strong" : "bg-ggc-accent"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`rounded-ggc-pill bg-ggc-surface block h-5 w-5 ${
                    offer.disabled ? "translate-x-0" : "translate-x-4"
                  }`}
                />
              </button>
              {liveLocked ? (
                <span id={liveReasonId} className="sr-only">
                  {liveReason}
                </span>
              ) : null}
              <span className="text-ggc-caption text-ggc-ink-muted">
                {offer.disabled
                  ? "Off · skipped in the order"
                  : "On · members see it"}
              </span>
            </span>
          ) : null
        }
      />
      {liveError ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {liveError}
        </p>
      ) : null}
      {offer.status === "pending_review" ? (
        <ReviewSection offer={offer} canReview={canReview} onDone={saved} />
      ) : null}
      {/* #5438 slice 3: shown only while a partner currency is held. */}
      <PartnerCurrencySection
        key={`${offer._id}:currency:${editing === "currency"}`}
        offer={offer}
        edit={section("currency")}
        readAt={offerQuery.dataUpdatedAt}
      />
      <PartnerLinkSection
        key={`${offer._id}:link:${editing === "link"}`}
        offer={offer}
        edit={section("link")}
      />
      <CashbackSection
        key={`${offer._id}:cash:${editing === "cashback" || editing === "upsize"}`}
        offer={offer}
        feePercent={feePercent}
        feeIsFallback={feeIsFallback}
        feePending={feePending}
        feeReadFailed={feeReadFailed}
        edit={cashbackEdit}
        upsizeOpen={editing === "upsize"}
        onEditUpsize={() => setEditing("upsize")}
        // #6498: any admin who manages brands sets up an upsize.
        canEditUpsize={canEdit || can("brands:manage")}
      />
      <CompetitorSection
        key={`${offer._id}:comp:${editing === "competitor"}`}
        offer={offer}
        edit={section("competitor")}
      />
      <TrackingPeriodSection
        key={`${offer._id}:track:${editing === "tracking"}`}
        offer={offer}
        edit={section("tracking")}
      />
      <TermsSection
        key={`${offer._id}:terms:${editing === "terms"}`}
        offer={offer}
        edit={section("terms")}
      />
      <RulesSection
        key={`${offer._id}:rules:${editing === "rules"}`}
        offer={offer}
        edit={section("rules")}
      />
      <CashbackTermsHistory
        offerId={offer._id}
        maxCap={offer.max_cap}
        memberRate={offer.commission_store}
      />
      <ChangeHistory
        entityType="offer"
        entityId={offer._id}
        description="Changes recorded for this program, with who made them."
      />
      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
