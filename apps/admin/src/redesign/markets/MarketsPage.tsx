"use client";

import { useMemo, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isHqCountrySet } from "@/lib/rbac/geoScope";
import { isSuperadminApiRole } from "@/lib/rbac/roles";

import PageHeader from "../PageHeader";
import { formatDateTimeLine } from "../format";
import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import AddCountryPanel from "./AddCountryPanel";
import {
  FeeRuleText,
  SignupsControl,
  WithdrawalsControl,
  useMarketSwitchFlow,
  type SwitchAsk,
} from "./MarketSwitches";
import {
  SIGNUPS_FILTER_OPTIONS,
  buildMarketRows,
  canSwitchMarket,
  countLine,
  filterMarketRows,
  keepRowOrder,
  legalWords,
  parseSignupsFilter,
  type MarketRow,
  type SignupsFilter,
} from "./marketsModel";
import { useMarketsOverview } from "./useMarketsOverview";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

/**
 * Markets (redesign tab 71, #4263). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=markets.
 *
 * 1A the list; 1C Add a country (side panel); 1D close new sign-ups and 1E
 * pause withdrawals (asked first, with a reason and the counts); 1F could not
 * load (switches hidden, never drawn as closed). 1B is MarketCountryPage.
 * Switches and Add a country are Super Admin only, as on the server.
 */

/** Board 1F's reason when the server sent no words of its own. */
const LOAD_FAILED = "The server did not answer. Try again in a moment.";

const SUBTITLE =
  "Each country GoGoCash runs in: can people sign up, can they withdraw, which fees apply. Open a country for its app menu, home layout and sign-in options.";

/** Board 1A's line under the country: the home country, or when it was last set. */
function countryLine(row: MarketRow): string | undefined {
  if (row.isHome) return "Home country, always open";
  return row.setAt ? `Set ${formatDateTimeLine(row.setAt)}` : undefined;
}

function sameOrder(
  rows: readonly MarketRow[],
  order: readonly string[],
): boolean {
  return (
    rows.length === order.length &&
    rows.every((row, index) => row.code === order[index])
  );
}

function columns(
  canEdit: (code: string) => boolean,
  onAsk: (ask: SwitchAsk) => void,
): DataTableColumn<MarketRow>[] {
  return [
    {
      key: "country",
      header: "Country",
      width: "minmax(0, 1.5fr)",
      cell: (row) => (
        <TextCell strong sub={countryLine(row)}>
          {`${row.name} (${row.code})`}
        </TextCell>
      ),
    },
    {
      key: "signups",
      header: "New sign-ups",
      width: "150px",
      cell: (row) => (
        // The country cell already says the home country is always open.
        <SignupsControl
          row={row}
          canEdit={canEdit(row.code)}
          onAsk={onAsk}
          homeNote={false}
        />
      ),
    },
    {
      key: "withdrawals",
      header: "Withdrawals",
      width: "170px",
      cell: (row) => (
        <WithdrawalsControl
          row={row}
          canEdit={canEdit(row.code)}
          onAsk={onAsk}
        />
      ),
    },
    {
      key: "fee",
      header: "Fee rule",
      width: "minmax(0, 1fr)",
      cell: (row) => <FeeRuleText row={row} />,
    },
    {
      key: "legal",
      header: "Legal",
      width: "150px",
      cell: (row) => (
        <TextCell>
          {row.legalVariants === null ? "—" : legalWords(row.legalVariants)}
        </TextCell>
      ),
    },
    {
      key: "menu",
      header: "App menu",
      width: "110px",
      cell: (row) => <TextCell>{row.menuTabs ?? "—"}</TextCell>,
    },
    {
      key: "open",
      header: "Open country",
      hideHeader: true,
      width: "72px",
      align: "end",
      cell: (row) => (
        <ButtonLink
          href={`/markets/${row.code}`}
          size="sm"
          aria-label={`Open ${row.name}`}
        >
          Open
        </ButtonLink>
      ),
    },
  ];
}

/** The scoped Super Admin's notice: which countries their switches cover. */
function coverageNotice(
  countrySet: readonly string[],
  rows: readonly MarketRow[],
): string {
  const names = countrySet.map(
    (code) => rows.find((row) => row.code === code)?.name ?? code,
  );
  return names.length === 0
    ? "Read only. Your access covers no country."
    : `Your access covers ${names.join(", ")}. The other countries are read only.`;
}

export default function MarketsPage() {
  const { apiRole, countrySet, ready } = usePermissions();
  // The server writes are @Roles('superadmin'); the mock sign-in reads super_admin.
  const superAdmin = isSuperadminApiRole(apiRole);
  // A Super Admin limited to some countries switches only those (#4922 is the
  // server's half). Adding a country is for one who covers every country.
  const canEditRow = (code: string) =>
    canSwitchMarket({ apiRole, countrySet }, code);
  const canAdd = superAdmin && isHqCountrySet(countrySet);

  const [search, setSearch] = useState("");
  const [signups, setSignups] = useState<SignupsFilter>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const [adding, setAdding] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Read again on every visit; nothing is drawn from the cache until it answers.
  const { overview, current } = useMarketsOverview();
  const flow = useMarketSwitchFlow(overview, canEditRow);

  const ranked = useMemo(
    () =>
      overview.data
        ? buildMarketRows(
            overview.data.countries,
            overview.data.view,
            overview.data.chrome,
          )
        : [],
    [overview.data],
  );
  // A flip keeps the row where it is (and its switch keeps focus) until a
  // country is added; the order is recorded the first time it is drawn, from
  // this visit's read, never from the cache a return visit starts with.
  const [order, setOrder] = useState<readonly string[]>([]);
  const rows = useMemo(() => keepRowOrder(ranked, order), [ranked, order]);
  if (current && !sameOrder(rows, order)) {
    setOrder(rows.map((row) => row.code));
  }
  const shown = useMemo(
    () => filterMarketRows(rows, search, signups),
    [rows, search, signups],
  );
  const openCount = rows.filter((row) => row.state?.launched).length;
  const tableColumns = columns(canEditRow, flow.ask);

  let body;
  if (!ready || overview.isPending || !current) {
    body = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={6}
        label="Loading markets"
      />
    );
  } else if (overview.isError) {
    // 1F: the switches are hidden. A load error never reads as closed.
    body = (
      <>
        <StateBlock
          variant="error"
          what="the countries"
          reason={getApiErrorMessage(overview.error, LOAD_FAILED)}
          onRetry={() => void overview.refetch()}
        />
        <Notice tone="rule">
          The switches stay hidden until the list loads, so no country looks
          closed by mistake.
        </Notice>
      </>
    );
  } else {
    const first = (page - 1) * pageSize;
    body = (
      <>
        {!superAdmin ? (
          <Notice tone="rule">
            Read only. Changing markets needs a Super Admin.
          </Notice>
        ) : !isHqCountrySet(countrySet) ? (
          <Notice tone="rule">{coverageNotice(countrySet, rows)}</Notice>
        ) : null}
        <section className="flex flex-col gap-1">
          <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
            Countries
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0 tabular-nums">
            {countLine(rows.length, openCount)}
          </p>
        </section>
        <FilterBar
          searchLabel="Search countries"
          searchPlaceholder="Country name or code"
          searchValue={search}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(1);
          }}
          filters={[
            {
              label: "New sign-ups",
              value: signups,
              options: SIGNUPS_FILTER_OPTIONS,
              onChange: (value) => {
                setSignups(parseSignupsFilter(value));
                setPage(1);
              },
            },
          ]}
        />
        {rows.length === 0 ? (
          <StateBlock
            variant="empty"
            title="No countries in the list yet"
            text={
              canAdd
                ? "Use Add a country to start."
                : "A Super Admin adds countries here."
            }
          />
        ) : shown.length === 0 ? (
          <StateBlock
            variant="empty"
            title={
              signups === "all"
                ? `No country matches "${search.trim()}"`
                : "No country matches these filters"
            }
            text={
              signups === "all"
                ? "Check the spelling, or search by the two-letter code."
                : "Clear filters to see every country."
            }
            onClearFilters={() => {
              setSearch("");
              setSignups("all");
              setPage(1);
            }}
          />
        ) : (
          <DataTable
            title="Countries"
            columns={tableColumns}
            rows={shown.slice(first, first + pageSize)}
            rowKey={(row) => row.code}
            minWidth={1040}
            stacked={{
              title: (row) => `${row.name} (${row.code})`,
              facts: ["signups", "withdrawals", "fee", "legal"],
              action: "open",
            }}
            pager={{
              page,
              pageSize,
              total: shown.length,
              onPageChange: setPage,
              onPageSizeChange: (size) => {
                setPageSize(size);
                setPage(1);
              },
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="font-ggc text-ggc-body text-ggc-ink relative flex w-full flex-col gap-6">
      <PageHeader
        title="Markets"
        icon="globe"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
        actions={
          canAdd && overview.isSuccess && current ? (
            <Button size="header" icon="plus" onClick={() => setAdding(true)}>
              Add a country
            </Button>
          ) : null
        }
      />
      {body}
      <DetailPanelDock>
        {adding ? (
          <AddCountryPanel
            existing={rows.map((row) => row.code)}
            onClose={() => setAdding(false)}
            onAdded={(message) => {
              setAdding(false);
              setToast(message);
            }}
          />
        ) : null}
      </DetailPanelDock>
      {flow.ui}
      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
