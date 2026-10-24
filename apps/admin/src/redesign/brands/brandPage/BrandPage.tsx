"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";

import {
  ALL_TAB,
  countryLabel,
  formatRate,
} from "@/components/brand/brandPageDisplay";
import { usePermissions } from "@/hooks/usePermissions";
import { apiClient } from "@/lib/api";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  BrandPageInfoInput,
  BrandPageView,
  BrandProgramme,
} from "@/types/brandPages";

import { formatDateTimeLine } from "../../format";
import PageHeader from "../../PageHeader";
import { ButtonLink } from "../../ui/Button";
import StatusPill from "../../ui/StatusPill";
import SummaryFrames, { type SummaryTotal } from "../../ui/SummaryFrames";
import BrandLogo from "../BrandLogo";
import { countLabel } from "../brandsDisplay";
import ChangeHistory from "../ChangeHistory";
import CountryPicker from "../CountryPicker";
import { Toast, type ToastMessage } from "../parts";
import StateBox from "../StateBox";
import BrandInfoSection from "./BrandInfoSection";
import LogoCoverSection from "./LogoCoverSection";
import { countryNames, joinNames, programCounts } from "./programDisplay";
import ProgramsSection from "./ProgramsSection";
import SwitchOffSection from "./SwitchOffSection";

const pageKey = (brandId: string, country: string) =>
  ["brand-pages", "page", brandId, country] as const;

function brandHref(brandId: string, code: string) {
  return `/brands/brand/${encodeURIComponent(brandId)}/${encodeURIComponent(code)}`;
}

/**
 * The brand page (redesign Page 6, #3513): one brand, one country tab at a
 * time, with what its customers see, its programs and main link, brand info,
 * logo and cover, switching it off, and its change history. Same data and
 * saves as today's brand page (`/admin/brand-pages/:brand/:country`).
 * Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=brands.
 */
export default function BrandPage({
  brandId,
  country,
}: {
  brandId: string;
  country: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { apiRole, can } = usePermissions();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const closeToast = useCallback(() => setToast(null), []);
  const key = pageKey(brandId, country);
  const query = useQuery({
    queryKey: key,
    queryFn: () => apiClient.getBrandPage(brandId, country),
    enabled: Boolean(brandId && country),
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
          icon="crossCircle"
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
  const customersFrame: SummaryTotal = {
    label: `${countryLabel(page.view)} customers see`,
    value: formatRate(page.customer_rate),
    unit: "",
    sub: mainProgram
      ? `From the main link, ${mainProgram.name}`
      : "No main link yet",
    barLabel: `Customers see ${formatRate(page.customer_rate)}`,
    segments: [],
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
      title: `${program.name} is the main link`,
      text: `${
        next.view === ALL_TAB
          ? "Members in every country it works in"
          : `${countryLabel(next.view)} customers`
      } now see ${formatRate(next.customer_rate)}.${recorded}`,
    });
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

  const canManage = can("brands:manage");
  const tabs = page.tabs.map((tab) => ({
    code: tab.code,
    name: countryLabel(tab.code),
    count: tab.count,
  }));

  return (
    <div className="flex flex-col gap-8">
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
          current={page.view}
          hrefFor={(code) => brandHref(brandId, code)}
        />
        <SummaryFrames
          totals={isAll ? [programsFrame] : [customersFrame, programsFrame]}
        />
      </div>
      <ProgramsSection page={page} onMakeMain={makeMain} />
      <BrandInfoSection
        key={JSON.stringify(page.info)}
        page={page}
        onSave={saveInfo}
      />
      <LogoCoverSection
        page={page}
        canEditLogo={canManage && page.media_edit?.logo !== false}
        canEditCover={canManage && page.media_edit?.cover !== false}
        onSave={saveMedia}
      />
      {/* DELETE /brand/:id is `brands:manage`; forcing it is superadmin. */}
      {canManage ? (
        <SwitchOffSection
          brandName={name}
          programCount={page.link_total}
          canForce={isSuperadminApiRole(apiRole)}
          onSwitchOff={(options) => apiClient.deleteBrand(brandId, options)}
          loadWarnings={() => apiClient.getBrandDeleteWarnings(brandId)}
          onDone={() => {
            reloadBrand();
            router.push("/brands");
          }}
        />
      ) : null}
      <ChangeHistory
        entityType="brand"
        entityId={page.brand._id}
        description="Changes to the brand info and main links, with who made them."
      />
      <Toast toast={toast} onClose={closeToast} />
    </div>
  );
}
