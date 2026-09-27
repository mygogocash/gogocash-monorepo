import Link from "next/link";

import Badge from "@/components/ui/badge/Badge";
import { ControlLink } from "@/components/ui/control/Control";
import type { BrandPageView } from "@/types/brandPages";

import { ALL_TAB } from "./brandPageDisplay";
import { Chip } from "./brandPageUi";
import ProgrammeStateTag from "./ProgrammeStateTag";

function chosenOn(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
}

/**
 * Top of a programme page when the programme belongs to a brand with several
 * links: which brand it is part of, whether it is the main link for the
 * country it was opened from, and the way back.
 */
export default function ProgrammeBrandHeader({
  page,
  offerId,
  fallbackName,
}: {
  page: BrandPageView;
  offerId: string;
  fallbackName: string;
}) {
  const programme = page.programmes.find((p) => p.offer_id === offerId);
  const brandName = page.brand.name || page.info.name;
  const href = `/brands/brand/${page.brand._id}/${page.view}`;
  const isMain = programme?.is_main === true;
  const mainFor = page.view === ALL_TAB ? "every country" : page.view;
  const chosenBy =
    isMain && page.main_link?.set_by
      ? `main link for ${mainFor}, chosen by ${page.main_link.set_by}${
          chosenOn(page.main_link.set_at)
            ? ` · ${chosenOn(page.main_link.set_at)}`
            : ""
        }`
      : "";

  return (
    <section
      className={`flex flex-col gap-4 rounded-2xl p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6 ${
        isMain
          ? "border-brand-500 bg-brand-50 dark:border-brand-400 dark:bg-brand-500/10 border-2"
          : "border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]"
      }`}
    >
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-head-lg font-semibold text-gray-900 dark:text-white">
            {programme?.name ?? fallbackName}
          </h3>
          {isMain ? (
            <Badge size="sm" color="primary">
              Main link · {page.view === ALL_TAB ? "every country" : page.view}
            </Badge>
          ) : programme ? (
            <ProgrammeStateTag state={programme.state} />
          ) : null}
        </div>
        <div className="text-head-sm-desc mt-1.5 flex flex-wrap items-center gap-2 text-gray-600 dark:text-gray-400">
          {programme ? <Chip>{programme.partner}</Chip> : null}
          <span>
            Programme · part of{" "}
            <Link
              href={href}
              className="text-brand-500 dark:text-brand-400 font-medium underline underline-offset-2"
            >
              {brandName}
            </Link>
          </span>
          {chosenBy ? <span>· {chosenBy}</span> : null}
        </div>
      </div>
      <ControlLink href={href}>← Back to {brandName}</ControlLink>
    </section>
  );
}
