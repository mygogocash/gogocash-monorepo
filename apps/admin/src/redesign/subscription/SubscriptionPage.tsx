"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  getSubscriptionPlans,
  getSubscriptionStats,
  getSubscriptions,
  postSubscriptionPlan,
  putSubscriptionAction,
  putSubscriptionPlan,
} from "@/lib/api/adminModulesApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type {
  Subscription,
  SubscriptionPlan,
  SubscriptionPlanInput,
} from "@/types/adminModules";

import { formatDateTimeParts } from "../format";
import { useDebouncedState } from "../member/useDebounced";
import PageHeader from "../PageHeader";
import Button from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import MemberCell from "../ui/MemberCell";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import SummaryFrames from "../ui/SummaryFrames";
import Toast, { type ToastMessage } from "../ui/Toast";
import PlanDialog from "./PlanDialog";
import PlansSection from "./PlansSection";
import ReadProblem, { RefreshProblem } from "./ReadProblem";
import SubscriberPanel from "./SubscriberPanel";
import {
  STATUS_FILTER_OPTIONS,
  SUBSCRIPTION_QUERY_ROOT,
  memberWords,
  newPlanBody,
  panelRowOf,
  parseStatusFilter,
  planChanges,
  planCurrency,
  planDraftChanged,
  planDraftFrom,
  planDraftProblems,
  planFilterOptions,
  planNameWords,
  startedSubLine,
  subscribersLine,
  subscriptionFrames,
  subscriptionStatusPill,
  subscriptionsQuery,
  type PlanDraft,
  type StatusFilter,
} from "./subscriptionModel";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const SUBTITLE =
  "Plans members pay for again and again, with their free trial.";

const NO_ANSWER = "The server did not answer. Try again in a moment.";

const SUBSCRIPTIONS_HEADING_ID = "subscription-list-heading";

/** A new plan goes out whole; an edit sends only what changed. */
type PlanSave =
  | { kind: "add"; name: string; body: SubscriptionPlanInput }
  | {
      kind: "edit";
      name: string;
      id: string;
      changes: Partial<SubscriptionPlanInput>;
    };

type Editor =
  | { kind: "closed" }
  | { kind: "add"; draft: PlanDraft; original: PlanDraft }
  | {
      kind: "edit";
      plan: SubscriptionPlan;
      draft: PlanDraft;
      original: PlanDraft;
    };

/**
 * Page 27 · Subscription (#4213). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=
 * subscription, after the classic route's GoGoPass check.
 *
 * Boards: 1A frames, plans and subscriptions; 1B a plan on edit mode (Add a
 * plan opens it empty); 1C one subscriber opened; 1D no subscribers yet; 1E
 * loading; 1F could not load. The server is Super Admin only: other roles
 * get no edit control, and a refused read shows the API's own words.
 * The plans are one THB list for every market, so Thailand's (#5287): Add a
 * plan and Edit also need an admin whose markets include Thailand
 * (`canMutateThbList`), as the API's plan saves do. A subscriber's Cancel
 * stays with every Super Admin: the server holds it to the admin's markets.
 */
export default function SubscriptionPage() {
  const { apiRole, isHq, canMutateThbList } = usePermissions();
  const mayEdit = isSuperadminApiRole(apiRole);
  const mayEditPlans = mayEdit && canMutateThbList;
  const queryClient = useQueryClient();

  const statsQ = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_ROOT, "stats"],
    queryFn: getSubscriptionStats,
  });
  const plansQ = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_ROOT, "plans"],
    queryFn: getSubscriptionPlans,
  });

  // Filters, page and the open subscriber stay in this component, never in
  // the URL: the list shows usernames.
  const [searchInput, setSearchInput] = useState("");
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  const [status, setStatus] = useState<StatusFilter>("");
  const [planId, setPlanId] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  // Any new filter starts at page 1 (render-time adjust; no effect).
  const filterKey = `${status}|${planId}|${search}`;
  const [pagedFor, setPagedFor] = useState(filterKey);
  if (pagedFor !== filterKey) {
    setPagedFor(filterKey);
    setPage(1);
  }
  const filtered = search !== "" || status !== "" || planId !== "";

  const query = subscriptionsQuery({ page, search, status, planId, pageSize });
  const listQ = useQuery({
    queryKey: [...SUBSCRIPTION_QUERY_ROOT, "list", query],
    queryFn: () => getSubscriptions(query),
    placeholderData: keepPreviousData,
  });
  // A page past the end: the list shrank after the pager was drawn.
  if (
    page > 1 &&
    listQ.isSuccess &&
    !listQ.isPlaceholderData &&
    listQ.data.data.length === 0 &&
    listQ.data.total > 0
  ) {
    setPage(1);
  }

  const [openRow, setOpenRow] = useState<Subscription | null>(null);
  const rows = listQ.data?.data ?? [];
  const panelRow = panelRowOf(openRow, rows);
  const rowKey = (row: Subscription) => row.id || `row-${rows.indexOf(row)}`;

  // Board 1D: no plans, no subscribers and no filter.
  const nothingYet =
    plansQ.isSuccess &&
    plansQ.data.length === 0 &&
    !filtered &&
    listQ.isSuccess &&
    listQ.data.total === 0;
  // 1D's Add a plan goes away with the first plan. Focus, back on it once the
  // pop-up closed, would fall to the page: move it to the Plans heading.
  const plansHeadingRef = useRef<HTMLHeadingElement>(null);
  const wasNothingYet = useRef(nothingYet);
  useEffect(() => {
    const leftBoard = wasNothingYet.current && !nothingYet;
    wasNothingYet.current = nothingYet;
    if (!leftBoard) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    plansHeadingRef.current?.focus();
  }, [nothingYet]);

  const [editor, setEditor] = useState<Editor>({ kind: "closed" });
  const [showProblems, setShowProblems] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const refreshAll = () =>
    queryClient.invalidateQueries({ queryKey: SUBSCRIPTION_QUERY_ROOT });

  const savePlan = useMutation({
    mutationFn: (input: PlanSave) =>
      input.kind === "edit"
        ? putSubscriptionPlan(input.id, input.changes)
        : postSubscriptionPlan(input.body),
    onSuccess: (_data, input) => {
      setEditor({ kind: "closed" });
      setToast({ title: "Plan saved", text: input.name });
      void refreshAll();
    },
    onError: (error) => setSaveError(getApiErrorMessage(error, NO_ANSWER)),
  });

  const cancelSubscription = useMutation({
    mutationFn: (row: Subscription) => putSubscriptionAction(row.id, "cancel"),
    onSuccess: (_data, row) => {
      setConfirming(false);
      // The server cancelled it: the panel says so now, even when the list
      // read again no longer holds the row (a Status filter) or fails.
      setOpenRow((open) =>
        open?.id && open.id === row.id ? { ...row, status: "cancelled" } : open,
      );
      setToast({
        title: "Subscription cancelled",
        text: `${planNameWords(row)} · ${memberWords(row)}`,
      });
      void refreshAll();
    },
    onError: (error) => setCancelError(getApiErrorMessage(error, NO_ANSWER)),
  });

  function openAdd() {
    if (!mayEditPlans) return;
    const draft = planDraftFrom(null);
    setShowProblems(false);
    setSaveError(null);
    setEditor({ kind: "add", draft, original: draft });
  }

  function openEdit(target: SubscriptionPlan) {
    // A plan read with no ID (the API's `_id` shape) would save to
    // /plans/undefined: its Edit is off until the server sends one.
    if (!mayEditPlans || !target.id) return;
    const draft = planDraftFrom(target);
    setShowProblems(false);
    setSaveError(null);
    setEditor({ kind: "edit", plan: target, draft, original: draft });
  }

  // A new plan is THB, the server's default; an edit keeps the plan's own.
  const editorCurrency =
    editor.kind === "edit" ? planCurrency(editor.plan) : "THB";

  function closeEditor() {
    if (savePlan.isPending) return;
    setEditor({ kind: "closed" });
  }

  function save() {
    if (editor.kind === "closed" || savePlan.isPending) return;
    setSaveError(null);
    if (Object.keys(planDraftProblems(editor.draft)).length > 0) {
      setShowProblems(true);
      return;
    }
    const name = editor.draft.name.trim();
    savePlan.mutate(
      editor.kind === "edit"
        ? {
            kind: "edit",
            name,
            id: editor.plan.id,
            changes: planChanges(editor.draft, editor.original),
          }
        : { kind: "add", name, body: newPlanBody(editor.draft) },
    );
  }

  function clearFilters() {
    setSearchInput("");
    settleSearch("");
    setStatus("");
    setPlanId("");
  }

  // A read again (after a save or a cancel) that failed while what was read
  // before is still here: the page stays, with a note (review r3 L2).
  const failedRefresh = [statsQ, plansQ, listQ].find(
    (read) => read.isRefetchError,
  );

  let body: ReactNode;
  if (statsQ.isPending || plansQ.isPending) {
    body = <PageLoading />;
  } else if (statsQ.isLoadingError || plansQ.isLoadingError) {
    // Board 1F: a read failed with nothing read before it. Try again only
    // when a failed read was not a refusal.
    const refused = [statsQ, plansQ].every(
      (read) => !read.isLoadingError || isRefusal(read.error),
    );
    body = (
      <ReadProblem
        what="the plans and subscriptions"
        error={statsQ.isLoadingError ? statsQ.error : plansQ.error}
        onRetry={
          refused
            ? null
            : () => {
                if (statsQ.isError) void statsQ.refetch();
                if (plansQ.isError) void plansQ.refetch();
                if (listQ.isError) void listQ.refetch();
              }
        }
      />
    );
  } else {
    const plans = plansQ.data;

    let list: ReactNode;
    if (listQ.isPending) {
      list = <SubscriptionsLoading />;
    } else if (listQ.isLoadingError) {
      // A read again that fails keeps the rows (the note above says so).
      list = (
        <ReadProblem
          what="subscriptions"
          error={listQ.error}
          onRetry={isRefusal(listQ.error) ? null : () => void listQ.refetch()}
        />
      );
    } else if (listQ.isPlaceholderData && listQ.data.total === 0) {
      // The last list's No match is not this list's answer (#5812 review r3, M1).
      list = <SubscriptionsLoading />;
    } else if (listQ.data.total === 0) {
      list = filtered ? (
        <StateBlock
          variant="empty"
          title="No subscriptions match these filters"
          text="Check the name or email, or pick another plan or status."
          onClearFilters={clearFilters}
        />
      ) : (
        <StateBlock variant="empty" {...noSubscribersWords(isHq)} />
      );
    } else if (listQ.data.data.length === 0) {
      // Subscriptions exist, but this page has none yet: page 1 is on its way.
      list = <SubscriptionsLoading />;
    } else {
      list = (
        <DataTable
          title="Subscriptions"
          columns={subscriptionColumns(setOpenRow)}
          rows={listQ.data.data}
          rowKey={rowKey}
          selectedKey={panelRow ? rowKey(panelRow) : null}
          minWidth={900}
          stacked={{
            title: (row) => `Subscription of ${memberWords(row)}`,
            status: "status",
            // The member's ID, not Renewal: the server sends no renewal
            // date yet, so that cell is the same on every row (#5707 S12).
            facts: ["plan", "started", "member"],
            action: "view",
          }}
          pager={{
            page,
            pageSize: pageSize,
            total: listQ.data.total,
            onPageChange: setPage,
            onPageSizeChange: (size: number) => {
              setPageSize(size);
              setPage(1);
            },
          }}
          pagerPlacement="inside"
        />
      );
    }

    body = (
      <>
        {failedRefresh ? (
          <RefreshProblem
            what="the plans and subscriptions"
            error={failedRefresh.error}
          />
        ) : null}
        <SummaryFrames totals={subscriptionFrames(statsQ.data)} />
        {nothingYet ? (
          <StateBlock
            variant="empty"
            title="No subscribers yet"
            text={
              mayEdit && !canMutateThbList
                ? "Subscribers show here from their first payment. Only admins whose markets include Thailand can add a plan: one THB plan list serves every country."
                : "Add a plan and set it Active; subscribers show here from their first payment."
            }
            action={
              mayEditPlans ? (
                <Button variant="secondary" onClick={openAdd}>
                  Add a plan
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <PlansSection
              plans={plans}
              mayEdit={mayEditPlans}
              outsideThailand={mayEdit && !canMutateThbList}
              onAdd={openAdd}
              onEdit={openEdit}
              headingRef={plansHeadingRef}
            />
            <SubscriptionsSection>
              <FilterBar
                searchLabel="Search subscriptions"
                searchPlaceholder="Name or email"
                searchValue={searchInput}
                onSearchChange={setSearchInput}
                filters={[
                  {
                    label: "Plan",
                    value: planId,
                    options: planFilterOptions(plans),
                    onChange: setPlanId,
                  },
                  {
                    label: "Status",
                    value: status,
                    options: STATUS_FILTER_OPTIONS,
                    onChange: (value) => setStatus(parseStatusFilter(value)),
                  },
                ]}
              />
              <div
                aria-busy={listQ.isFetching}
                className="flex min-w-0 flex-col"
              >
                {list}
              </div>
            </SubscriptionsSection>
          </>
        )}
        <DetailPanelDock>
          <SubscriberPanel
            row={panelRow}
            plans={plans}
            mayCancel={mayEdit}
            onCancel={() => {
              setCancelError(null);
              setConfirming(true);
            }}
            onClose={() => setOpenRow(null)}
          />
        </DetailPanelDock>
      </>
    );
  }

  return (
    <div className="relative flex min-h-[calc(100dvh-10rem)] flex-col gap-5">
      <PageHeader
        title="Subscription"
        icon="refresh"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {body}

      {editor.kind !== "closed" ? (
        <PlanDialog
          title={
            editor.kind === "edit"
              ? `Edit plan: ${editor.plan.name}`
              : "Add a plan"
          }
          subtitle={
            editor.kind === "edit"
              ? (subscribersLine(editor.plan.subscriberCount) ?? undefined)
              : undefined
          }
          draft={editor.draft}
          currency={editorCurrency}
          onDraftChange={(draft) => setEditor({ ...editor, draft })}
          problems={
            showProblems ? planDraftProblems(editor.draft, editorCurrency) : {}
          }
          changed={planDraftChanged(editor.draft, editor.original)}
          busy={savePlan.isPending}
          error={saveError}
          onSave={save}
          onClose={closeEditor}
        />
      ) : null}

      <ConfirmDialog
        open={confirming && panelRow !== null}
        title="Cancel this subscription?"
        consequence={
          panelRow
            ? `${planNameWords(panelRow)} for ${memberWords(panelRow)} is cancelled and does not renew. This cannot be undone here.`
            : ""
        }
        confirmLabel="Cancel subscription"
        tone="danger"
        busy={cancelSubscription.isPending}
        error={cancelError}
        onConfirm={() => {
          if (panelRow?.id) cancelSubscription.mutate(panelRow);
        }}
        onCancel={() => setConfirming(false)}
      />

      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}

/** Board 1E: grey blocks for the frames, the plans and the list. */
function PageLoading() {
  return (
    <>
      <StateBlock
        variant="loading"
        shape="frames"
        count={3}
        label="Loading the subscription frames"
      />
      <StateBlock
        variant="loading"
        shape="lines"
        count={3}
        label="Loading the plans"
      />
      <SubscriptionsSection>
        <div aria-busy="true" className="flex min-w-0 flex-col">
          <SubscriptionsLoading />
        </div>
      </SubscriptionsSection>
    </>
  );
}

function SubscriptionsLoading() {
  return (
    <StateBlock
      variant="loading"
      shape="rows"
      count={5}
      label="Loading subscriptions"
    />
  );
}

function SubscriptionsSection({ children }: { children: ReactNode }) {
  return (
    <section
      aria-labelledby={SUBSCRIPTIONS_HEADING_ID}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2
          id={SUBSCRIPTIONS_HEADING_ID}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Subscriptions
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">Newest first.</p>
      </div>
      {children}
    </section>
  );
}

/**
 * The list's empty words. The list, the frames and each plan's subscribers
 * are all held to the admin's markets (#5286), so an admin held to some
 * markets is told it is their markets that have none.
 */
function noSubscribersWords(isHq: boolean): { title: string; text: string } {
  return isHq
    ? {
        title: "No subscribers yet",
        text: "Subscribers show here from their first payment.",
      }
    : {
        title: "No subscribers in your markets yet",
        text: "Subscribers in your markets show here from their first payment.",
      };
}

function subscriptionColumns(
  onView: (row: Subscription) => void,
): DataTableColumn<Subscription>[] {
  return [
    {
      key: "member",
      header: "Member",
      width: "minmax(0, 1.4fr)",
      // D3: the username over the user ID; the ID alone when there is none.
      cell: (row) =>
        row.userId.trim() ? (
          <MemberCell name={row.userName} id={row.userId} />
        ) : (
          <TextCell>{memberWords(row)}</TextCell>
        ),
    },
    {
      key: "plan",
      header: "Plan",
      width: "minmax(0, 1fr)",
      cell: (row) => <TextCell>{planNameWords(row)}</TextCell>,
    },
    {
      key: "started",
      header: "Started",
      width: "170px",
      cell: (row) => (
        <TextCell sub={startedSubLine(row)}>
          {formatDateTimeParts(row.startDate).date}
        </TextCell>
      ),
    },
    {
      key: "status",
      header: "Status",
      width: "130px",
      cell: (row) => <StatusPill {...subscriptionStatusPill(row.status)} />,
    },
    {
      key: "renewal",
      header: "Renewal",
      width: "130px",
      // The API stores no auto-renew (#5286): never "on" or "off".
      cell: () => <TextCell>Not available</TextCell>,
    },
    {
      key: "view",
      header: "View",
      hideHeader: true,
      width: "96px",
      align: "end",
      cell: (row) => (
        <Button
          variant="secondary"
          size="sm"
          aria-label={`View ${memberWords(row)}`}
          onClick={() => onView(row)}
        >
          View
        </Button>
      ),
    },
  ];
}
