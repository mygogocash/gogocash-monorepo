"use client";

import { useEffect, useMemo, useState } from "react";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import { ButtonLink } from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import { NumberedSteps, type NumberedStep } from "../ui/ProgressSteps";
import StateBlock from "../ui/StateBlock";
import { useAddressView } from "../ui/useAddressView";
import { adminGuideCorrection } from "./adminGuideAddress";
import {
  GUIDE_HOW_TOS,
  filterHowTos,
  findHowTo,
  groupsWithHowTos,
  type GuideHowTo,
} from "./guideHowTos";
import PageContainer from "../ui/PageContainer";

function stepsForHowTo(howTo: GuideHowTo): NumberedStep[] {
  return howTo.steps.map((title) => ({
    title,
    state: "todo" as const,
  }));
}

/**
 * Admin guide (redesign tab 80, #4272). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=admin-guide on `/support`.
 *
 * Boards: 1A guide list, 1B a how-to opened, 1C no results. 1D (profile menu
 * link) lives on FrameProfileMenu and is pinned from this folder's tests.
 * How-tos are app-local; there is no server call.
 */
export default function AdminGuidePage() {
  const [search, setSearch] = useState("");
  const { params, openId, replace, openRecord, closeRecord, dropRecord } =
    useAddressView();

  const matched = useMemo(() => filterHowTos(GUIDE_HOW_TOS, search), [search]);
  const sections = useMemo(() => groupsWithHowTos(matched), [matched]);
  const openHowTo = findHowTo(openId);
  const searching = search.trim().length > 0;

  // A bad `open` leaves the address. A well-formed id stays until this
  // effect reads the catalog, then leaves when that how-to is not in it.
  // Search words stay in component state.
  useEffect(() => {
    const patch = adminGuideCorrection(params);
    if (Object.keys(patch).length > 0) {
      replace(patch);
      return;
    }
    if (openId === null) return;
    if (!GUIDE_HOW_TOS.some((howTo) => howTo.id === openId)) dropRecord(openId);
  }, [params, replace, openId, dropRecord]);

  let body;
  if (matched.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No how-tos match that search"
        text="Try another word, or clear the search to see every section."
        onClearFilters={searching ? () => setSearch("") : undefined}
      />
    );
  } else {
    body = (
      <div className="flex flex-col gap-8">
        {sections.map(({ group, howTos }) => (
          <section key={group.id} aria-labelledby={`guide-group-${group.id}`}>
            <h2
              id={`guide-group-${group.id}`}
              className="text-ggc-card-title text-ggc-ink m-0 mb-3"
            >
              {group.label}
            </h2>
            <ul className="rounded-ggc-xl border-ggc-line m-0 list-none border p-0">
              {howTos.map((howTo, index) => {
                const selected = openId === howTo.id;
                return (
                  <li
                    key={howTo.id}
                    className={index > 0 ? "border-ggc-line border-t" : ""}
                  >
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => openRecord(howTo.id)}
                      className={`text-ggc-body focus-visible:outline-ggc-focus flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 ${
                        selected
                          ? "bg-ggc-accent-soft text-ggc-accent-strong font-medium"
                          : "text-ggc-ink hover:bg-ggc-surface-raised"
                      }`}
                    >
                      <span>{howTo.title}</span>
                      <span className="text-ggc-caption text-ggc-ink-muted shrink-0">
                        {howTo.pageLabel}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    );
  }

  return (
    <PageContainer width="wide" className="relative">
      <PageHeader
        title="Admin guide"
        icon="doc"
        subtitle="Find how to do a job in the admin in a few clicks. Search or pick a section, open a how-to, then follow the short steps."
      />

      <FilterBar
        searchLabel="Search how-tos"
        searchPlaceholder="Search by title or step"
        searchValue={search}
        onSearchChange={setSearch}
        height={36}
      />

      {body}

      <DetailPanelDock>
        <DetailPanel
          open={openHowTo !== null}
          title={openHowTo?.title ?? ""}
          density="roomy"
          recordId={openHowTo?.id}
          closeLabel="Close how-to"
          onClose={() => closeRecord()}
          meta={
            openHowTo ? (
              <p className="text-ggc-caption text-ggc-ink-muted m-0">
                Updated {formatDateTimeLine(openHowTo.updatedAt)}
              </p>
            ) : null
          }
        >
          {openHowTo ? (
            <div className="flex flex-col gap-5">
              <ButtonLink
                href={openHowTo.pageHref}
                variant="secondary"
                size="md"
              >
                Open {openHowTo.pageLabel}
              </ButtonLink>
              <NumberedSteps
                label={`${openHowTo.title}, steps`}
                steps={stepsForHowTo(openHowTo)}
              />
            </div>
          ) : null}
        </DetailPanel>
      </DetailPanelDock>
    </PageContainer>
  );
}
