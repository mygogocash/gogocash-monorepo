"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useRef, useState } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { useSystemFeePercent } from "@/hooks/useSystemFeePercent";
import { getAffiliateCatalogCoverage } from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY } from "@/lib/query/offersQueries";

import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import DataTable, {
  type DataTableColumn,
  type DataTableStacked,
} from "../ui/DataTable";
import FormField from "../ui/FormField";
import Notice from "../ui/Notice";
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
  formatPartnerRatePercent,
  formatRatePercent,
  hasPartnerPercent,
  partnerNetworkRows,
  partnerRatesLine,
  type PartnerNetworkRow,
} from "./commissionModel";
import PageContainer from "../ui/PageContainer";

const COVERAGE_QUERY_KEY = ["admin", "affiliate-catalog-coverage"] as const;
const NETWORKS_QUERY_KEY = ["commission-management-networks"] as const;

/**
 * One partner's programs as the cache keeps them (#5477): the whole
 * `{ data: rows }` body of `GET /admin/commission-management/brands`. The
 * classic brand form and the classic Commission page keep that body under the
 * same key, so this page keeps it too and draws its rows. A rows array under
 * the key crashed this page after a brand page, and cost the brand page its
 * saved app link after this page. One shape also means the link saved here is
 * the one the brand page shows when the admin goes back to it.
 */
type ProgramsBody = { data: CommissionProgramRow[] };

async function loadProgramsBody(networkId: string): Promise<ProgramsBody> {
  return { data: await listCommissionPrograms(networkId) };
}

/** The rows of a kept body. Module-level, so `select` keeps one reference. */
function programRows(body: ProgramsBody): CommissionProgramRow[] {
  return body.data;
}

/**
 * The kept body with the saved link on the saved program only, in the same
 * `{ data: rows }` shape. The App link and the classic brand form then show
 * the saved link before the reload lands, and also when the reload fails
 * (#5477). The server keeps the link trimmed, as Save link sends it.
 */
function withSavedLink(
  body: ProgramsBody | undefined,
  save: LinkSave,
): ProgramsBody | undefined {
  if (!body || !Array.isArray(body.data)) return body;
  return {
    ...body,
    data: body.data.map((row) =>
      row.id === save.offerId ? { ...row, appDeeplink: save.deeplink } : row,
    ),
  };
}

/**
 * One program of one partner. A best-rate answer and an App link draft belong
 * to the program they were made for, and are only drawn or saved while that
 * program is the one picked (#5458).
 */
type ProgramKey = { offerId: string; affiliateNetworkId: string };

/**
 * One press of Get best rate: the program it asks about, its name, and how
 * many Partner or Program changes came before it.
 */
type BestRateAsk = ProgramKey & { name: string; changeCount: number };

/**
 * Below 768px a partner network is a card (#5707 S12): headed by its name,
 * with its connection pill beside it and the programs sent, the live count
 * and the last sync under it. Read only, so no action.
 */
const NETWORK_STACKED: DataTableStacked<PartnerNetworkRow> = {
  title: (row) => row.name,
  status: "connection",
  facts: ["programs", "live", "synced"],
};

/** One press of Save link: the program, its own link, and the toast line. */
type LinkSave = ProgramKey & { deeplink: string; programLine: string };

function isSameProgram(a: ProgramKey, b: ProgramKey): boolean {
  return (
    a.offerId === b.offerId && a.affiliateNetworkId === b.affiliateNetworkId
  );
}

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
  // #5538: through the shared hook, never a query of its own under its key:
  // a bare number kept there was read as no fee by every other screen.
  const fee = useSystemFeePercent();

  const networks = networksQuery.data ?? [];
  const [networkId, setNetworkId] = useState("");
  const resolvedNetworkId = networkId || networks[0]?.id || "";

  const programsQuery = useQuery({
    queryKey: [
      ...COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      resolvedNetworkId,
    ],
    queryFn: () => loadProgramsBody(resolvedNetworkId),
    select: programRows,
    enabled: Boolean(resolvedNetworkId),
    // The app client never reads a kept entry again on mount. A brand saved
    // on its own route only marks this list invalidated while the page is
    // closed, so the page reads it again on opening when it is invalidated or
    // older than the stale time, and not when it is fresh (#5477).
    refetchOnMount: true,
  });

  const programs = programsQuery.data ?? [];
  const [programId, setProgramId] = useState("");
  const resolvedProgramId = programId || programs[0]?.id || "";
  const selected = programs.find((row) => row.id === resolvedProgramId) ?? null;
  // The pinned program left the list on a reload (another admin turned it
  // off, or the list moved). The select says so, not the first program left,
  // and nothing is asked for it or saved to it until a listed one is picked.
  const pinnedGone = Boolean(programId) && !selected;
  const here: ProgramKey = {
    offerId: resolvedProgramId,
    affiliateNetworkId: resolvedNetworkId,
  };

  // A draft typed or suggested for one program is never another one's (#5458).
  const [linkOverride, setLinkOverride] = useState<{
    program: ProgramKey;
    value: string;
  } | null>(null);
  const linkDraft =
    linkOverride && isSameProgram(linkOverride.program, here)
      ? linkOverride.value
      : (selected?.appDeeplink ?? "");
  const linkDirty = isDirty(linkDraft, selected?.appDeeplink ?? "");

  // The best-rate answer, with the program it was asked for and whether its
  // pop-up is open. Drawn only while that program is picked (#5458).
  const [best, setBest] = useState<{
    program: ProgramKey;
    answer: BestRateResponse;
    open: boolean;
  } | null>(null);
  const bestHere = best && isSameProgram(best.program, here) ? best : null;
  // Get best rate opens the pop-up, and is off while the rate loads, so a
  // browser drops focus from it first: the pop-up hands focus back here.
  const getBestRef = useRef<HTMLButtonElement>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  // A refused save, with the program it was for: drawn only on that program,
  // never in another program's pop-up or under its Save link.
  const [saveError, setSaveError] = useState<{
    program: ProgramKey;
    message: string;
  } | null>(null);
  const saveErrorHere =
    saveError && isSameProgram(saveError.program, here)
      ? saveError.message
      : null;
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const saveWaitId = useId();

  // The best rate Save link waits for: set by Get best rate, cleared only when
  // the answer (or the refusal) for the program picked is shown (#5458).
  const [awaited, setAwaited] = useState<BestRateAsk | null>(null);
  // Partner and Program changes so far. An answer asked for before the latest
  // change is dropped when it lands: never drawn, never in the App link.
  const changeCount = useRef(0);

  const fetchBest = useMutation({
    mutationFn: (ask: BestRateAsk) =>
      fetchBestRate({
        offerId: ask.offerId,
        affiliateNetworkId: ask.affiliateNetworkId,
      }),
    onSuccess: (answer, ask) => {
      if (ask.changeCount !== changeCount.current) return;
      const program = {
        offerId: ask.offerId,
        affiliateNetworkId: ask.affiliateNetworkId,
      };
      setAwaited(null);
      setFetchError(null);
      setBest({ program, answer, open: true });
      setLinkOverride({ program, value: answer.suggestedDeeplink });
    },
    onError: (error, ask) => {
      if (ask.changeCount !== changeCount.current) return;
      setAwaited(null);
      setBest(null);
      setFetchError(
        getApiErrorMessage(
          error,
          "Could not reach the partner. Check its keys, then try again.",
        ),
      );
    },
  });

  const saveLink = useMutation({
    mutationFn: (save: LinkSave) =>
      saveProgramLink({ offerId: save.offerId, deeplink: save.deeplink }),
    onSuccess: (_data, save) => {
      // The saved link is drawn at once, never the previous one under "Link
      // saved"; the reload below then shows what the server kept.
      queryClient.setQueryData<ProgramsBody>(
        [
          ...COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
          save.affiliateNetworkId,
        ],
        (body) => withSavedLink(body, save),
      );
      // Only the saved program's refusal, draft and pop-up end here: the
      // admin may have picked another program while it saved.
      setSaveError((shown) =>
        shown && isSameProgram(shown.program, save) ? null : shown,
      );
      setLinkOverride((draft) =>
        draft && isSameProgram(draft.program, save) ? null : draft,
      );
      setBest((shown) =>
        shown && isSameProgram(shown.program, save)
          ? { ...shown, open: false }
          : shown,
      );
      setToast({ title: "Link saved", text: save.programLine });
      void queryClient.invalidateQueries({
        queryKey: COMMISSION_MANAGEMENT_BRANDS_ROOT_QUERY_KEY,
      });
    },
    onError: (error, save) => {
      setSaveError({
        program: {
          offerId: save.offerId,
          affiliateNetworkId: save.affiliateNetworkId,
        },
        message: getApiErrorMessage(error, "The app link could not be saved."),
      });
    },
  });

  // A change resets the request and Get best rate pins the program, so a rate
  // still loading is always for the program picked.
  const asking = fetchBest.isPending;
  const bestOpen = Boolean(bestHere?.open);
  const saveWait =
    canManage && awaited
      ? asking
        ? `Save link is off until the best rate for ${awaited.name} is shown.`
        : `The program changed while the best rate for ${awaited.name} was loading, so that rate was not used. Get the best rate for ${selected?.name ?? "a program"} to turn Save link on.`
      : null;

  /**
   * Pin the program the admin works on: a reload of the list never moves an
   * answer or a typed link to whichever program it puts first.
   */
  function pinProgram() {
    setNetworkId(resolvedNetworkId);
    setProgramId(resolvedProgramId);
  }

  function askBestRate() {
    if (!canManage || !selected || !resolvedNetworkId) return;
    pinProgram();
    const ask: BestRateAsk = {
      ...here,
      name: selected.name,
      changeCount: changeCount.current,
    };
    setAwaited(ask);
    fetchBest.mutate(ask);
  }

  /**
   * Save link sends the program picked with its own link, never another
   * program's. The page button is off while `saveWait` holds; the pop-up's is
   * only drawn once the fresh answer for the program picked is shown.
   */
  function saveLinkHere() {
    const deeplink = linkDraft.trim();
    if (!selected || !deeplink) return;
    saveLink.mutate({
      ...here,
      deeplink,
      programLine: `${selected.name} · ${selected.affiliateNetworkName}`,
    });
  }

  /**
   * Partner or Program changed. A best rate still loading is dropped when it
   * lands, and Save link waits for the next one asked for this program.
   */
  function programChanged() {
    changeCount.current += 1;
    fetchBest.reset();
    setLinkOverride(null);
    setBest(null);
    setFetchError(null);
  }

  function editLink(value: string) {
    pinProgram();
    setLinkOverride({ program: here, value });
  }

  const partnerRows = useMemo(
    () => partnerNetworkRows(coverageQuery.data ?? []),
    [coverageQuery.data],
  );

  const networkOptions = networks.map((network) => ({
    value: network.id,
    label: network.name,
  }));
  const programOptions = [
    ...(pinnedGone
      ? [
          {
            value: programId,
            label: "Program no longer listed",
            disabled: true,
          },
        ]
      : []),
    ...programs.map((program) => ({
      value: program.id,
      label: program.name,
    })),
  ];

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
        stacked={NETWORK_STACKED}
      />
    );
  }

  return (
    <PageContainer width="reading">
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
              programChanged();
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
                        label: programsQuery.isError
                          ? "Could not load programs"
                          : "No programs for this partner",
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
              programChanged();
            }}
          />
        </div>

        {/* A failed read is not a partner with no programs (#5477). After a
            failed reload, the programs already listed stay above this. */}
        {programsQuery.isError ? (
          <StateBlock
            variant="error"
            what="programs"
            reason={getApiErrorMessage(
              programsQuery.error,
              "the server did not answer.",
            )}
            onRetry={() => {
              void programsQuery.refetch();
            }}
          />
        ) : null}

        {canManage ? (
          <div>
            <Button
              ref={getBestRef}
              size="sm"
              disabled={
                !selected ||
                !resolvedNetworkId ||
                asking ||
                programsQuery.isPending
              }
              onClick={askBestRate}
            >
              {asking ? "Getting best rate…" : "Get best rate"}
            </Button>
          </div>
        ) : null}

        {/* Not for a program no longer listed: its Try again would ask nothing. */}
        {fetchError && !pinnedGone ? (
          <StateBlock
            variant="error"
            what="the partner rate"
            reason={fetchError}
            onRetry={askBestRate}
          />
        ) : null}

        {selected ? (
          <FactsRow program={selected} best={bestHere?.answer ?? null} />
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
              onChange={(event) => editLink(event.target.value)}
              placeholder="https://…"
              className="border-ggc-line bg-ggc-surface-raised text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint font-ggc-mono focus-visible:outline-ggc-focus rounded-ggc-md h-9 border px-3 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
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
                  saveLink.isPending ||
                  saveWait !== null
                }
                aria-describedby={saveWait ? saveWaitId : undefined}
                onClick={saveLinkHere}
              >
                {saveLink.isPending ? "Saving…" : "Save link"}
              </Button>
              {/* Always mounted, so a screen reader hears the reason when it
                  shows or changes, e.g. right after a Program change. */}
              <div role="status">
                {saveWait ? (
                  <div className="pt-2">
                    <Notice tone="rule" id={saveWaitId}>
                      {saveWait}
                    </Notice>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          {saveErrorHere && !bestOpen ? (
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              {saveErrorHere}
            </p>
          ) : null}
        </div>
      </section>

      {bestHere && selected ? (
        <BestRateDialog
          open={bestHere.open}
          program={selected}
          best={bestHere.answer}
          fee={fee}
          linkDraft={linkDraft}
          busy={saveLink.isPending}
          error={saveErrorHere}
          canSave={canManage}
          onLinkChange={editLink}
          onSave={saveLinkHere}
          onClose={() => {
            if (saveLink.isPending) return;
            setBest((shown) => (shown ? { ...shown, open: false } : shown));
            // Another program's refusal stays for when it is picked again.
            setSaveError((shown) =>
              shown && isSameProgram(shown.program, here) ? null : shown,
            );
          }}
          returnFocus={() => getBestRef.current}
        />
      ) : null}

      <Toast message={toast} onClose={() => setToast(null)} />
    </PageContainer>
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
  // #5491 review: a 0 answer means no partner rate is a plain percent, not
  // that the partner pays 0%, so the partner's own words stay.
  const partnerWords =
    partnerRatesLine(best?.partnerRates) !== "—"
      ? partnerRatesLine(best?.partnerRates)
      : partnerRatesLine(program.partnerRates);
  const rate =
    best && hasPartnerPercent(best.bestRatePercent)
      ? formatPartnerRatePercent(best.bestRatePercent)
      : partnerWords !== "—"
        ? partnerWords
        : best
          ? "—"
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
