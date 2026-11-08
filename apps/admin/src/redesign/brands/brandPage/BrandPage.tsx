"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";

import type {
  AdminV2BrandSwitchResponse,
  AdminV2BrandSwitchState,
} from "@gogocash/contracts";

import {
  ALL_TAB,
  countryLabel,
  formatRate,
} from "@/components/brand/brandPageDisplay";
import { usePermissions } from "@/hooks/usePermissions";
import { FramePageCrumbs } from "../../frame/pageCrumbs";
import { apiClient } from "@/lib/api";
import {
  getBrandSwitchState,
  switchBrand,
} from "@/lib/api/adminV2BrandsMarketingApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { maxCapCurrency } from "@/lib/offerMaxCap";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  BrandPageInfoInput,
  BrandPageView,
  BrandProgramme,
} from "@/types/brandPages";

import { formatDateTimeLine, formatMoney } from "../../format";
import PageHeader from "../../PageHeader";
import { ButtonLink } from "../../ui/Button";
import DetailPanelDock from "../../ui/DetailPanelDock";
import StatusPill from "../../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../../ui/SummaryFrames";
import BrandLogo from "../BrandLogo";
import { countLabel } from "../brandsDisplay";
import ChangeHistory from "../ChangeHistory";
import CountryPicker from "../CountryPicker";
import { Toast, type ToastMessage } from "../parts";
import StateBox from "../StateBox";
import AddProgramPanel from "./AddProgramPanel";
import BrandInfoSection from "./BrandInfoSection";
import LogoCoverSection from "./LogoCoverSection";
import {
  countryNames,
  joinNames,
  placeWord,
  programCounts,
} from "./programDisplay";
import ProgramsSection from "./ProgramsSection";
import SwitchOffSection from "./SwitchOffSection";

const pageKey = (brandId: string, country: string) =>
  ["brand-pages", "page", brandId, country] as const;
const switchKey = (brandId: string) => ["brand-switch", brandId] as const;

function brandHref(brandId: string, code: string) {
  return `/brands/brand/${encodeURIComponent(brandId)}/${encodeURIComponent(code)}`;
}

/**
 * The brand page (redesign Page 6, #3513): one brand, one country tab at a
 * time, with what its customers see, its programs and their order (#4537), brand info,
 * logo and cover, switching it off and on again (#3981), and its change
 * history. Same data and saves as today's brand page
 * (`/admin/brand-pages/:brand/:country`); the switch is
 * `PATCH /brand/:id/switch`, read back from `GET /brand/:id`.
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands.
 */
export default function BrandPage({
  brandId,
  country,
}: {
  brandId: string;
  country: string;
}) {
  const queryClient = useQueryClient();
  const { can, apiRole } = usePermissions();
  const canManage = can("brands:manage");
  const canAddProgram = isSuperadminApiRole(apiRole);
  // #4537: the order and main-link saves are superadmin on the server.
  const canPickPrimary = isSuperadminApiRole(apiRole);
  // #4356: so is the brand info save (PATCH /admin/brand-pages/:brand/:country).
  const canEditInfo = isSuperadminApiRole(apiRole);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [addProgramOpen, setAddProgramOpen] = useState(false);
  const closeToast = useCallback(() => setToast(null), []);
  const key = pageKey(brandId, country);
  const query = useQuery({
    queryKey: key,
    queryFn: () => apiClient.getBrandPage(brandId, country),
    enabled: Boolean(brandId && country),
  });
  // Whether the brand is switched off: only the admins who may switch it.
  const switchState = useQuery({
    queryKey: switchKey(brandId),
    queryFn: () => getBrandSwitchState(brandId),
    enabled: Boolean(brandId) && canManage,
  });

  // A save changes every program of the brand: every tab of this page (but
  // `fresh`, when the save returned it), the program pages and the lists.
  const reloadBrand = (fresh?: string) => {
    void queryClient.invalidateQueries({
      predicate: (q) =>
        q.queryKey[0] === "brand-pages" &&
        q.queryKey[1] === "page" &&
        q.queryKey[2] === brandId &&
        q.queryKey[3] !== fresh,
      refetchType: "all",
    });
    queryClient.removeQueries({ queryKey: ["getOffersDetailData"] });
    void queryClient.invalidateQueries({ queryKey: ["brand-pages", "list"] });
    void queryClient.invalidateQueries({ queryKey: ["offers", "list"] });
    void queryClient.invalidateQueries({
      queryKey: ["admin-activity", "brand", brandId],
    });
  };
  const settle = (next: BrandPageView) => {
    queryClient.setQueryData(key, next);
    reloadBrand(country);
  };

  if (query.isPending) {
    return (
      <div aria-busy="true" className="flex flex-col gap-6">
        <span className="sr-only">Loading the brand page</span>
        <span className="rounded-ggc-lg bg-ggc-subtle block h-14 w-2/3" />
        <span className="rounded-ggc-2xl bg-ggc-subtle block h-36" />
        <span className="rounded-ggc-xl bg-ggc-subtle block h-72" />
      </div>
    );
  }
  if (query.isError || !query.data) {
    return (
      <div className="flex flex-col gap-6">
        <StateBox
          icon="warning"
          title="This brand page could not be loaded"
          alert
          action={
            <ButtonLink href="/brands" variant="secondary">
              Back to brands
            </ButtonLink>
          }
        >
          {`The brand may have no program in ${countryLabel(country)}, or the link is wrong. ${getApiErrorMessage(query.error, "")}`.trim()}
        </StateBox>
      </div>
    );
  }

  const page = query.data;
  const name = page.brand.name || page.info.name || "Brand";
  const isAll = page.view === ALL_TAB;
  const live = page.programmes.some((p) => p.state === "live");
  const counts = programCounts(page.programmes);
  const where = isAll ? "all countries" : countryLabel(page.view);
  const mainProgram = page.programmes.find((p) => p.is_main) ?? null;

  const programsFrame: SummaryTotal = {
    label: `Programs in ${where}`,
    value: page.programmes.length.toLocaleString("en-US"),
    unit: page.programmes.length === 1 ? "program" : "programs",
    sub: (
      [
        [counts.live, "live"],
        [counts.waiting, "waiting"],
        [counts.paused, "paused"],
        [counts.inactive, "inactive"],
      ] as const
    )
      .filter(([n]) => n > 0)
      .map(([n, word]) => `${n} ${word}`)
      .join(" · "),
    barLabel: `Live ${counts.live}, waiting for review ${counts.waiting}, paused ${counts.paused}, inactive ${counts.inactive}`,
    segments: [
      { value: counts.live, color: "green" },
      { value: counts.waiting, color: "blue" },
      { value: counts.paused, color: "gold" },
      { value: counts.inactive, color: "grey" },
    ],
  };
  const feePercent = page.fee_percent ?? 30;
  const memberShare = Math.max(0, 100 - feePercent);
  // #2849, #4365: the cap is in the currency the payout counts it in (USD on
  // a non-THB program); `max_cap_currency` is the main program's currency.
  // Cut to 2 decimals, never rounded (#3106), as on the program page.
  const maxCapLine =
    page.max_cap != null && page.max_cap > 0
      ? `max ${formatMoney(page.max_cap, maxCapCurrency(page.max_cap_currency))}`
      : null;
  const economicsSub =
    page.partner_rate != null
      ? [
          `partner pays ${formatRate(page.partner_rate)}`,
          `GoGoCash keeps ${feePercent}%`,
          ...(maxCapLine ? [maxCapLine] : []),
        ].join(" · ")
      : mainProgram
        ? `From ${mainProgram.name}`
        : page.program_order?.saved
          ? "No live program in the order"
          : "No Primary yet";
  const customersFrame: SummaryTotal = {
    label: `${countryLabel(page.view)} customers see`,
    value: formatRate(page.customer_rate),
    unit: "",
    sub: economicsSub,
    barLabel:
      page.partner_rate != null
        ? `Customers get ${memberShare}% of the partner rate; GoGoCash keeps ${feePercent}%`
        : `Customers see ${formatRate(page.customer_rate)}`,
    segments:
      page.partner_rate != null
        ? [
            { value: memberShare, color: "green" },
            { value: feePercent, color: "grey" },
          ]
        : [],
  };

  const makeMain = async (program: BrandProgramme) => {
    const next = await apiClient.setBrandMainLink(
      brandId,
      country,
      program.offer_id,
    );
    settle(next);
    const recorded =
      next.main_link?.set_by && next.main_link.set_at
        ? ` Recorded as ${next.main_link.set_by} · ${formatDateTimeLine(next.main_link.set_at)}.`
        : "";
    setToast({
      title: `${program.name} is the Primary`,
      text: `${
        next.view === ALL_TAB
          ? "Members in every country it works in"
          : `${countryLabel(next.view)} customers`
      } now see ${formatRate(next.customer_rate)}.${recorded}`,
    });
  };

  // #4537: move a program to a place in this country's order (0 = Primary).
  const moveProgram = async (program: BrandProgramme, place: number) => {
    const next = await apiClient.setBrandProgramOrder(
      brandId,
      country,
      program.offer_id,
      place,
    );
    settle(next);
    // The toast says what the server saved, never only what was asked.
    const where = countryLabel(next.view);
    const saved = next.program_order;
    const recorded =
      saved?.set_by && saved.set_at
        ? ` Recorded as ${saved.set_by} · ${formatDateTimeLine(saved.set_at)}.`
        : "";
    const now = next.programmes.find((p) => p.offer_id === program.offer_id);
    if (saved?.primary_offer_id === program.offer_id) {
      setToast({
        title: `${program.name} is primary in ${where}`,
        text: `${where} customers now see ${formatRate(next.customer_rate)}.${recorded}`,
      });
    } else if (typeof now?.place === "number" && now.place > 0) {
      setToast({
        title: `${program.name} is ${placeWord(now.place)} in ${where}`,
        text: `Customers get it only when every live program above it stops working.${recorded}`,
      });
    } else {
      setToast({
        title: `The order in ${where} did not change`,
        text: "Open the brand page again to see the order as it is now.",
      });
    }
  };

  // #4537: save an order the page shows but no admin saved, as it is.
  const saveShownOrder = async () => {
    const primaryId = page.program_order?.primary_offer_id;
    if (!primaryId) return;
    const next = await apiClient.setBrandProgramOrder(
      brandId,
      country,
      primaryId,
      0,
    );
    settle(next);
    const where = countryLabel(next.view);
    const saved = next.program_order;
    setToast(
      saved?.saved
        ? {
            title: `The order in ${where} is saved`,
            text: `When the Primary stops working, the next live program in the order takes over.${
              saved.set_by && saved.set_at
                ? ` Recorded as ${saved.set_by} · ${formatDateTimeLine(saved.set_at)}.`
                : ""
            }`,
          }
        : {
            title: `The order in ${where} was not saved`,
            text: "Open the brand page again to see the order as it is now.",
          },
    );
  };

  const saveInfo = async (input: BrandPageInfoInput) => {
    settle(await apiClient.updateBrandPageInfo(brandId, country, input));
    setToast({
      title: "Brand info saved",
      text: `Copied to every program of ${name}.`,
    });
  };

  const saveMedia = async (kind: "logo" | "banner", file: File) => {
    await apiClient.uploadBrandMedia(brandId, {
      logo: kind === "logo" ? file : null,
      banner: kind === "banner" ? file : null,
    });
    reloadBrand();
    setToast({
      title: kind === "logo" ? "Square logo saved" : "Cover saved",
      text: `Shown on every program of ${name}.`,
    });
  };

  const switched = (result: AdminV2BrandSwitchResponse) => {
    const next: AdminV2BrandSwitchState = {
      disabled: !result.on,
      switched_off: result.switched_off,
    };
    queryClient.setQueryData(switchKey(brandId), next);
    // Programs change state with the brand: reload every view of them.
    reloadBrand();
    const count = `${result.programs} ${result.programs === 1 ? "program" : "programs"}`;
    setToast(
      result.on
        ? {
            title: `${name} is on again`,
            text: `Members see it again, with ${count}.`,
          }
        : {
            title: `Switched off ${name}`,
            text: `Members no longer see it. Its ${count} are kept and come back when you switch it on again.`,
          },
    );
  };

  const tabs = page.tabs.map((tab) => ({
    code: tab.code,
    name: countryLabel(tab.code),
    count: tab.count,
  }));

  return (
    <div className="flex flex-col gap-8">
      <FramePageCrumbs crumbs={[name]} />
      <div className="flex flex-col gap-6">
        <PageHeader
          title={name}
          icon="store"
          media={<BrandLogo name={name} logo={page.media.logo} />}
          pills={<StatusPill status={live ? "Live" : "Inactive"} />}
          subtitle={[
            page.info.category,
            joinNames(countryNames(page.countries)),
            countLabel(page.link_total, "program", "programs"),
          ]
            .filter(Boolean)
            .join(" · ")}
        />
        <CountryPicker
          tabs={tabs.slice(0, 6)}
          more={tabs.slice(6)}
          countUnit={{ one: "program", many: "programs" }}
          current={page.view}
          hrefFor={(code) => brandHref(brandId, code)}
        />
        <SummaryFrames
          totals={isAll ? [programsFrame] : [customersFrame, programsFrame]}
        />
      </div>
      <ProgramsSection
        page={page}
        canEdit={canPickPrimary}
        onMakeMain={makeMain}
        onMove={moveProgram}
        onSaveOrder={saveShownOrder}
        onAddProgram={canAddProgram ? () => setAddProgramOpen(true) : undefined}
      />
      <BrandInfoSection
        key={JSON.stringify(page.info)}
        page={page}
        canEdit={canEditInfo}
        onSave={saveInfo}
      />
      <LogoCoverSection
        page={page}
        canEditLogo={canManage && page.media_edit?.logo !== false}
        canEditCover={canManage && page.media_edit?.cover !== false}
        onSave={saveMedia}
      />
      {/* PATCH /brand/:id/switch is `brands:manage`, like the delete. */}
      {canManage ? (
        <SwitchOffSection
          brandName={name}
          programCount={page.link_total}
          switchedOff={
            switchState.data ? switchState.data.switched_off : undefined
          }
          deleted={
            switchState.data?.disabled === true &&
            !switchState.data.switched_off
          }
          stateError={
            switchState.isError
              ? `Could not check whether ${name} is switched off. ${getApiErrorMessage(switchState.error, "")}`.trim()
              : null
          }
          onSwitch={(input) => switchBrand(brandId, input)}
          onDone={switched}
          onRefused={() =>
            void queryClient.invalidateQueries({
              queryKey: switchKey(brandId),
            })
          }
        />
      ) : null}
      <ChangeHistory
        brandId={page.brand._id}
        description="Every change to this brand and its programs, with who made them."
      />
      <Toast toast={toast} onClose={closeToast} />
      {canAddProgram ? (
        <DetailPanelDock>
          <AddProgramPanel
            open={addProgramOpen}
            brandId={page.brand._id}
            brandName={name}
            pageView={page.view}
            onClose={() => setAddProgramOpen(false)}
            onAdded={() => {
              reloadBrand();
              setToast({
                title: `Program added to ${name}`,
                text: "It shows in Programs. Undo stays on Brand grouping.",
              });
            }}
          />
        </DetailPanelDock>
      ) : null}
    </div>
  );
}
