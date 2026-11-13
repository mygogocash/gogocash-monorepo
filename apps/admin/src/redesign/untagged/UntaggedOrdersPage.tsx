"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import {
  getUntaggedOrdersWeekly,
  type UntaggedShopWeek,
} from "@/lib/api/untaggedOrdersApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import Button from "../ui/Button";
import DataTable, {
  TextCell,
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import { distinctTitles } from "../ui/distinctTitles";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames, { type SummaryTotal } from "../ui/SummaryFrames";
import { useAddressView } from "../ui/useAddressView";
import { untaggedViewCorrection, untaggedWeekHref } from "./untaggedAddress";
import {
  againstWeekBefore,
  alertFactsLine,
  defaultWeekId,
  findWeek,
  overAlertWords,
  previousWeek,
  shopsForWeek,
  shopsOverAlert,
  weekOptions,
} from "./untaggedModel";
import PageContainer from "../ui/PageContainer";

/**
 * Below 768px a shop is a card (#5707 S12): headed by the shop and its
 * partner, with the count, the change on the week before and the alert. The
 * greyed Open brand button sits under More details. A shop with no name is
 * named by its offer, and two offers with one shop name and partner add the
 * offer ID, so two cards never share a heading. No h2 sits between the page's
 * h1 and the list, so the cards are h2.
 */
function shopStacked(
  rows: readonly UntaggedShopWeek[],
): DataTableStacked<UntaggedShopWeek> {
  return {
    title: distinctTitles(rows, shopTitle, (row) => `offer ${row.offerId}`),
    facts: ["partner", "count", "against", "alert"],
    headingLevel: 2,
  };
}

function shopTitle(row: UntaggedShopWeek): string {
  const shop = row.shop.trim() || `Offer ${row.offerId}`;
  const network = row.network.trim();
  return network ? `${shop}, ${network}` : shop;
}

/**
 * Untagged orders (redesign tab 18, #4203). Behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=untagged on `/conversion/untagged`.
 *
 * Boards: 1A this week, 1B an older week, 1C none this week, 1D loading,
 * 1E could not load. Read only. HQ only. "Open brand" stays greyed until
 * #4201 adds the brand page id on each row.
 *
 * The chosen week lives in the address (#5707 S13). The default week is
 * omitted. Back steps through weeks. `open` is an offer id on that week.
 * This report has no page and no Show. A bad `open` is the kit's to strip.
 */
export default function UntaggedOrdersPage() {
  const { isHq } = usePermissions();
  const address = useAddressView();
  const { replace, push, dropRecord } = address;
  const query = useQuery({
    queryKey: ["conversion", "untagged-orders", "weekly"] as const,
    queryFn: getUntaggedOrdersWeekly,
    enabled: isHq,
    retry: false,
  });

  const weeks = query.data?.weeks ?? [];
  const rows = query.data?.rows ?? [];
  const threshold = query.data?.threshold ?? null;

  const requestedWeek = address.params.get("week");
  const selectedWeekId =
    requestedWeek !== null && findWeek(weeks, requestedWeek)
      ? requestedWeek
      : defaultWeekId(weeks);
  const selected = findWeek(weeks, selectedWeekId) ?? weeks[0] ?? null;
  const prior = previousWeek(weeks, selected);
  const shopRows = useMemo(
    () => (selected ? shopsForWeek(rows, selected.week) : []),
    [rows, selected],
  );
  const overCount = selected
    ? shopsOverAlert(rows, selected.week, threshold)
    : 0;
  const listAnswered = query.isSuccess && query.data != null;
  const missingOpen =
    listAnswered &&
    address.openId !== null &&
    !shopRows.some((row) => String(row.offerId) === address.openId)
      ? address.openId
      : null;

  // A default or unknown week leaves once the report has answered. A bad
  // `open` is the kit's to strip; this effect does not write `open`.
  useEffect(() => {
    if (!query.data) return;
    const patch = untaggedViewCorrection(address.params, query.data.weeks);
    if (patch) replace(patch);
  }, [query.data, address.params, replace]);

  // A well-formed offer id stays until the report answers, then leaves when
  // that week does not list it.
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);

  const options = weekOptions(weeks);

  const totals: SummaryTotal[] = [
    {
      label: selected?.inProgress
        ? "This week so far"
        : selected
          ? `Week ${selected.week}`
          : "This week so far",
      value: selected ? String(selected.total) : "—",
      unit: selected?.total === 1 ? "untagged order" : "untagged orders",
      foot: selected
        ? `${formatDateTimeLine(selected.startsOn)} – ${formatDateTimeLine(selected.endsOn)}`
        : undefined,
    },
    {
      // On this week (1A) the second frame stays "Last week"; on an older
      // week (1B) it names that earlier week id.
      label:
        selected?.inProgress || !prior ? "Last week" : `Week ${prior.week}`,
      value: prior ? String(prior.total) : "—",
      unit: prior?.total === 1 ? "untagged order" : "untagged orders",
      foot: prior
        ? `${formatDateTimeLine(prior.startsOn)} – ${formatDateTimeLine(prior.endsOn)}`
        : "No earlier week in this report",
    },
    {
      label: "Shops over the alert level",
      value: String(overCount),
      unit: overCount === 1 ? "shop" : "shops",
      foot:
        threshold !== null
          ? `${threshold} untagged orders per shop in one week`
          : "Alert level not reported",
    },
  ];

  const columns: readonly DataTableColumn<UntaggedShopWeek>[] = [
    {
      key: "shop",
      header: "Shop",
      width: "minmax(140px, 1.2fr)",
      cell: (row) => <TextCell strong>{row.shop || "—"}</TextCell>,
    },
    {
      key: "partner",
      header: "Partner",
      width: "minmax(120px, 0.9fr)",
      cell: (row) => <TextCell>{row.network || "—"}</TextCell>,
    },
    {
      key: "count",
      header: "Untagged orders",
      width: "minmax(100px, 0.6fr)",
      cell: (row) => <TextCell>{String(row.count)}</TextCell>,
    },
    {
      key: "against",
      header: "Against the week before",
      width: "minmax(160px, 1fr)",
      cell: (row) => <TextCell>{againstWeekBefore(row)}</TextCell>,
    },
    {
      key: "alert",
      header: "Alert",
      width: "minmax(140px, 0.9fr)",
      cell: (row) => {
        const words = overAlertWords(row.count, threshold);
        return words ? (
          <span className="text-ggc-body text-ggc-warning font-medium">
            {words}
          </span>
        ) : (
          <TextCell>—</TextCell>
        );
      },
    },
    {
      key: "open",
      // Named for screen readers only: a header cell with no name reads as
      // an unnamed column (#5705 review round 1, L3).
      header: "Open brand",
      hideHeader: true,
      width: "140px",
      cell: () => (
        <StateBlock variant="waiting">
          <Button variant="secondary" size="sm">
            Open brand
          </Button>
        </StateBlock>
      ),
    },
  ];

  if (!isHq) {
    return (
      <PageContainer width="wide">
        <PageHeader
          title="Untagged orders"
          icon="untagged"
          subtitle="Head office spots a shop whose orders arrive with no member on them, before members complain."
        />
        <Notice tone="rule">
          Untagged orders are visible to head-office admins only.
        </Notice>
      </PageContainer>
    );
  }

  let body;
  if (query.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading untagged orders"
      />
    );
  } else if (query.isError) {
    body = (
      <StateBlock
        variant="error"
        what="untagged orders"
        reason={getApiErrorMessage(query.error, "the server did not answer.")}
        onRetry={() => void query.refetch()}
      />
    );
  } else if (!query.data) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={5}
        label="Loading untagged orders"
      />
    );
  } else {
    const empty = shopRows.length === 0;
    body = (
      <>
        <Notice tone="rule">{alertFactsLine(query.data)}</Notice>

        <SummaryFrames totals={totals} />

        {options.length > 0 ? (
          <FormField
            id="untagged-week"
            as="select"
            label="Week"
            value={selected?.week ?? ""}
            options={options.map((option) => ({
              value: option.week,
              label: option.label,
            }))}
            onChange={(event) => {
              const next = event.target.value;
              push(
                untaggedWeekHref(next === defaultWeekId(weeks) ? null : next),
              );
            }}
          />
        ) : null}

        {empty ? (
          <StateBlock
            variant="empty"
            title="No untagged orders this week"
            text="Every shop stayed under the alert level for this week. Pick an older week to compare."
          />
        ) : (
          <DataTable
            title="Shops"
            columns={columns}
            rows={shopRows}
            rowKey={(row) => `${row.week}:${row.network}:${row.offerId}`}
            // The 1000px least width it always had, until this page gets its
            // own fit pass (#5707 review round 1, L2).
            minWidth={1000}
            density="list"
            stacked={shopStacked(shopRows)}
          />
        )}
      </>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Untagged orders"
        icon="untagged"
        subtitle="Head office spots a shop whose orders arrive with no member on them (tracking broken), before members complain. Counts only — no order numbers and no member IDs."
      />
      {body}
    </PageContainer>
  );
}
