"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { getAffiliateCatalogCoverage } from "@/lib/api/adminModulesApi";
import { apiClient } from "@/lib/api";
import { DEFAULT_PLATFORM_FEE_PERCENT } from "@/lib/commissionFee";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import FormField from "../ui/FormField";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import Toast, { type ToastMessage } from "../ui/Toast";
import BestRateDialog from "./BestRateDialog";
import {
  fetchBestRate,
  listCommissionNetworks,
  listCommissionPrograms,
  saveProgramLink,
  type BestRateResponse,
  type CommissionProgramRow,
} from "./commissionApi";
import {
  formatCap,
  formatRatePercent,
  partnerNetworkRows,
  partnerRatesLine,
  type PartnerNetworkRow,
} from "./commissionModel";

const COVERAGE_QUERY_KEY = ["admin", "affiliate-catalog-coverage"] as const;
const NETWORKS_QUERY_KEY = ["commission-management-networks"] as const;
const FEE_QUERY_KEY = ["admin", "system-fee-percent"] as const;

const NETWORK_COLUMNS: readonly DataTableColumn<PartnerNetworkRow>[] = [
  {
    key: "partner",
    header: "Partner",
    width: "minmax(140px, 1.2fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink font-medium">{row.name}</span>
    ),
  },
  {
    key: "connection",
    header: "Connection",
    width: "minmax(120px, 0.9fr)",
    cell: (row) => (
      <StatusPill dot label={row.connection.label} tone={row.connection.tone} />
    ),
  },
  {
    key: "programs",
    header: "Programs sent",
    width: "120px",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink tabular-nums">
        {row.programsSent}
      </span>
    ),
  },
  {
    key: "live",
    header: "Live in GoGoCash",
    width: "140px",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink tabular-nums">
        {row.liveInGoGoCash}
      </span>
    ),
  },
  {
    key: "synced",
    header: "Last synced",
    width: "minmax(140px, 1fr)",
    cell: (row) => (
      <span className="text-ggc-body text-ggc-ink-muted">{row.lastSynced}</span>
    ),
  },
];

/**
 * Page 36, Commission (#4224): partner network health and a best-rate check
 * for one program. Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=commission on
 * `/brands?tab=commission`. Awaiting-review counts stay off (#3884).
 */
export default function CommissionPage() {
  const queryClient = useQueryClient();
  const { can } = usePermissions();
  const canManage = can("brands:manage");

  const coverageQuery = useQuery({
    queryKey: COVERAGE_QUERY_KEY,
    queryFn: getAffiliateCatalogCoverage,
  });
  const networksQuery = useQuery({
    queryKey: NETWORKS_QUERY_KEY,
    queryFn: listCommissionNetworks,
  });
  const feeQuery = useQuery({
    queryKey: FEE_QUERY_KEY,
    queryFn: async () => {
      const fees = await apiClient.getFee();
      const system = fees[0]?.system;
      return typeof system === "number" && Number.isFinite(system)
        ? system
        : DEFAULT_PLATFORM_FEE_PERCENT;
    },
    staleTime: 60_000,
  });

  const networks = networksQuery.data ?? [];
  const [networkId, setNetworkId] = useState("");
  const resolvedNetworkId = networkId || networks[0]?.id || "";

  const programsQuery = useQuery({
    queryKey: [
      ...COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      resolvedNetworkId,
    ],
    queryFn: () => listCommissionPrograms(resolvedNetworkId),
    enabled: Boolean(resolvedNetworkId),
  });

  const programs = programsQuery.data ?? [];
  const [programId, setProgramId] = useState("");
  const resolvedProgramId = programId || programs[0]?.id || "";
  const selected = programs.find((row) => row.id === resolvedProgramId) ?? null;

  const [linkOverride, setLinkOverride] = useState<string | null>(null);
  const linkDraft =
    linkOverride !== null ? linkOverride : (selected?.appDeeplink ?? "");
  const linkDirty = isDirty(linkDraft, selected?.appDeeplink ?? "");

  const [best, setBest] = useState<BestRateResponse | null>(null);
  const [bestOpen, setBestOpen] = useState(false);
  // Get best rate opens the pop-up, and is off while the rate loads, so a
  // browser drops focus from it first: the pop-up hands focus back here.
  const getBestRef = useRef<HTMLButtonElement>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const fetchBest = useMutation({
    mutationFn: () =>
      fetchBestRate({
        offerId: resolvedProgramId,
        affiliateNetworkId: resolvedNetworkId,
      }),
    onSuccess: (data) => {
      setFetchError(null);
      setBest(data);
      setLinkOverride(data.suggestedDeeplink);
      setBestOpen(true);
    },
    onError: (error) => {
      setBest(null);
      setBestOpen(false);
      setFetchError(
        getApiErrorMessage(
          error,
          "Could not reach the partner. Check its keys, then try again.",
        ),
      );
    },
  });

  const saveLink = useMutation({
    mutationFn: () =>
      saveProgramLink({
        offerId: resolvedProgramId,
        deeplink: linkDraft.trim(),
      }),
    onSuccess: () => {
      setSaveError(null);
      setLinkOverride(null);
      setBestOpen(false);
      setToast({
        title: "Link saved",
        text: selected
          ? `${selected.name} · ${selected.affiliateNetworkName}`
          : undefined,
      });
      void queryClient.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
    },
    onError: (error) => {
      setSaveError(
        getApiErrorMessage(error, "The app link could not be saved."),
      );
    },
  });

  const partnerRows = useMemo(
    () => partnerNetworkRows(coverageQuery.data ?? []),
    [coverageQuery.data],
  );

  const networkOptions = networks.map((network) => ({
    value: network.id,
    label: network.name,
  }));
  const programOptions = programs.map((program) => ({
    value: program.id,
    label: program.name,
  }));

  const partnersLoading = coverageQuery.isPending || networksQuery.isPending;
  const partnersError = coverageQuery.isError || networksQuery.isError;
  const partnersErrorReason = coverageQuery.isError
    ? getApiErrorMessage(coverageQuery.error, "the server did not answer.")
    : networksQuery.isError
      ? getApiErrorMessage(networksQuery.error, "the server did not answer.")
      : "";

  let partnersBody;
  if (partnersLoading) {
    partnersBody = (
      <StateBlock
        variant="loading"
        shape="rows"
        count={4}
        label="Loading partner networks"
      />
    );
  } else if (partnersError) {
    partnersBody = (
      <StateBlock
        variant="error"
        what="partner networks"
        reason={partnersErrorReason}
        onRetry={() => {
          void coverageQuery.refetch();
          void networksQuery.refetch();
        }}
      />
    );
  } else if (partnerRows.length === 0) {
    partnersBody = (
      <StateBlock
        variant="empty"
        title="No partner networks"
        text="Catalogue coverage will show here once networks are configured."
      />
    );
  } else {
    partnersBody = (
      <DataTable
        title="Partner networks"
        columns={NETWORK_COLUMNS}
        rows={partnerRows}
        rowKey={(row) => row.key}
        minWidth={720}
        density="list"
      />
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-6">
      <PageHeader
        title="Commission"
        icon="coins"
        subtitle="Check that each partner network is connected and sending programs, and ask a partner for the best rate, caps and app link of one program."
      />

      <section
        aria-labelledby="partner-networks"
        className="flex flex-col gap-3"
      >
        <h2
          id="partner-networks"
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Partner networks
        </h2>
        {partnersBody}
      </section>

      <section
        aria-labelledby="best-rate"
        className="border-ggc-line rounded-ggc-xl flex flex-col gap-4 border p-4 sm:p-5"
      >
        <div>
          <h2
            id="best-rate"
            className="text-ggc-card-title text-ggc-ink m-0 font-bold"
          >
            Best rate for one program
          </h2>
          <p className="text-ggc-body text-ggc-ink-muted m-0 mt-1">
            Pick a partner and a program, get the best rate from the partner,
            then save the app link if it should change.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField
            as="select"
            label="Partner"
            value={resolvedNetworkId}
            options={
              networkOptions.length > 0
                ? networkOptions
                : [{ value: "", label: "No partners", disabled: true }]
            }
            disabled={networksQuery.isPending || networks.length === 0}
            onChange={(event) => {
              setNetworkId(event.target.value);
              setProgramId("");
              setLinkOverride(null);
              setBest(null);
              setBestOpen(false);
              setFetchError(null);
            }}
          />
          <FormField
            as="select"
            label="Program"
            value={resolvedProgramId}
            options={
              programsQuery.isPending
                ? [{ value: "", label: "Loading…", disabled: true }]
                : programOptions.length > 0
                  ? programOptions
                  : [
                      {
                        value: "",
                        label: "No programs for this partner",
                        disabled: true,
                      },
                    ]
            }
            disabled={
              programsQuery.isPending ||
              !resolvedNetworkId ||
              programs.length === 0
            }
            onChange={(event) => {
              setProgramId(event.target.value);
              setLinkOverride(null);
              setBest(null);
              setBestOpen(false);
              setFetchError(null);
            }}
          />
        </div>

        {canManage ? (
          <div>
            <Button
              ref={getBestRef}
              size="sm"
              disabled={
                !resolvedProgramId ||
                !resolvedNetworkId ||
                fetchBest.isPending ||
                programsQuery.isPending
              }
              onClick={() => fetchBest.mutate()}
            >
              {fetchBest.isPending ? "Getting best rate…" : "Get best rate"}
            </Button>
          </div>
        ) : null}

        {fetchError ? (
          <StateBlock
            variant="error"
            what="the partner rate"
            reason={fetchError}
            onRetry={() => {
              if (!canManage) return;
              fetchBest.mutate();
            }}
          />
        ) : null}

        {selected ? (
          <FactsRow program={selected} best={best} />
        ) : programsQuery.isPending ? (
          <StateBlock
            variant="loading"
            shape="lines"
            count={2}
            label="Loading program"
          />
        ) : null}

        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-ggc-body text-ggc-ink font-medium">
              App link
            </span>
            <input
              type="url"
              value={linkDraft}
              disabled={!selected || !canManage || saveLink.isPending}
              onChange={(event) => setLinkOverride(event.target.value)}
              placeholder="https://…"
              className="border-ggc-line bg-ggc-surface-raised text-ggc-body text-ggc-ink font-ggc-mono focus-visible:outline-ggc-focus rounded-ggc-md h-9 border px-3 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>
          {canManage ? (
            <div>
              <Button
                variant="secondary"
                size="sm"
                disabled={
                  !selected ||
                  !linkDirty ||
                  !linkDraft.trim() ||
                  saveLink.isPending
                }
                onClick={() => saveLink.mutate()}
              >
                {saveLink.isPending ? "Saving…" : "Save link"}
              </Button>
            </div>
          ) : null}
          {saveError && !bestOpen ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {saveError}
            </p>
          ) : null}
        </div>
      </section>

      {best && selected ? (
        <BestRateDialog
          open={bestOpen}
          program={selected}
          best={best}
          feePercent={feeQuery.data ?? null}
          linkDraft={linkDraft}
          busy={saveLink.isPending}
          error={saveError}
          canSave={canManage}
          onLinkChange={setLinkOverride}
          onSave={() => saveLink.mutate()}
          onClose={() => {
            if (saveLink.isPending) return;
            setBestOpen(false);
            setSaveError(null);
          }}
          returnFocus={() => getBestRef.current}
        />
      ) : null}

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}

function FactsRow({
  program,
  best,
}: {
  program: CommissionProgramRow;
  best: BestRateResponse | null;
}) {
  const currency = best?.currency || program.currency;
  const rate = best
    ? formatRatePercent(best.bestRatePercent)
    : partnerRatesLine(program.partnerRates) !== "—"
      ? partnerRatesLine(program.partnerRates)
      : formatRatePercent(program.adminCommission);
  const partnerCap = formatCap(
    best ? (best.partnerMaxCap ?? null) : (program.partnerMaxCap ?? null),
    currency,
  );
  const memberCap = formatCap(
    best ? (best.adminMaxCap ?? null) : (program.maxCap ?? null),
    currency,
  );
  const tracking = best?.trackingModel?.trim()
    ? best.trackingModel
    : program.trackingLink?.trim()
      ? "Tracking link on file"
      : "—";

  return (
    <dl className="bg-ggc-subtle rounded-ggc-lg m-0 grid grid-cols-2 gap-3 p-3 sm:grid-cols-4">
      <Fact label="Partner rate" value={rate} />
      <Fact label="Partner max cap" value={partnerCap} />
      <Fact label="Max cap members see" value={memberCap} />
      <Fact label="Tracking" value={tracking} />
    </dl>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-ggc-caption text-ggc-ink-muted m-0">{label}</dt>
      <dd className="text-ggc-body text-ggc-ink m-0 mt-0.5 [overflow-wrap:anywhere]">
        {value}
      </dd>
    </div>
  );
}
