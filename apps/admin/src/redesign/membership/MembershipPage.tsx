"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  type AdminV2MembershipSummary,
  type AdminV2SummaryResponse,
} from "@gogocash/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import {
  getMembershipStats,
  getMembershipUsers,
} from "@/lib/api/adminModulesApi";
import { getMembershipSummary } from "@/lib/api/adminV2SharedApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole } from "@/lib/rbac/roles";
import type { UserMembership } from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import { useDebouncedState } from "../member/useDebounced";
import PageHeader from "../PageHeader";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import FilterBar from "../ui/FilterBar";
import Notice from "../ui/Notice";
import StateBlock from "../ui/StateBlock";
import SummaryFrames from "../ui/SummaryFrames";
import DeleteBlockedDialog, {
  type DeleteBlockedKind,
} from "./DeleteBlockedDialog";
import MemberPanel, { type MemberChange } from "./MemberPanel";
import MembersTable from "./MembersTable";
import {
  createTier,
  deleteTier,
  getTierRows,
  updateTier,
} from "./membershipApi";
import {
  LEFT_THIS_MONTH,
  MEMBER_STATUS_OPTIONS,
  checkTierDraft,
  emptyTierDraft,
  errorCode,
  errorStatus,
  memberFrames,
  memberName,
  membersQuery,
  monthFrames,
  parseMemberStatus,
  summaryQuery,
  tierChanges,
  tierDraftFrom,
  tierUnchangedWords,
  type MemberStatusFilter,
  type TierDraft,
  type TierDraftField,
  type TierRow,
} from "./membershipModel";
import TierDialog from "./TierDialog";
import TiersTable from "./TiersTable";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

const SUBTITLE =
  "Paid membership tiers, what each one gives, and who is on them.";
const NO_ANSWER = "The server did not answer. Try again in a moment.";
/**
 * #5535: a tier save with no clear answer (a 5xx, an edge page, no answer) may
 * have saved, so the pop-up says so and the tiers are read again.
 */
const SAVE_UNCONFIRMED =
  "We could not confirm the save, so it may have been saved. The list is read again: check the tier before you save it again.";

/** Every read on this page sits under the classic page's root key. */
const ROOT = ["admin", "membership"] as const;
const STATS_KEY = [...ROOT, "stats"] as const;
const TIERS_KEY = [...ROOT, "v2", "tiers"] as const;

type TierEdit = {
  /** Null for Add a tier. */
  tier: TierRow | null;
  draft: TierDraft;
  errors: Partial<Record<TierDraftField, string>>;
  serverError: string | null;
};

type Blocked = {
  tier: TierRow;
  reason: string;
  kind: DeleteBlockedKind;
  error: string | null;
};

/**
 * Membership, redesign page 26 (#4212), behind
 * NEXT_PUBLIC_ADMIN_DESIGN_MIX=membership on /membership.
 *
 * Boards: 1A the frames, the tiers and the members on a paid tier; 1B a tier
 * on edit mode (Add a tier is the same pop-up, empty); 1C one member opened;
 * 1D delete blocked; 1E no members yet; 1F loading; 1G could not load.
 * Every route is Super Admin only (membership.controller.ts): other roles
 * see no change control, and the server's refusal shows its own words.
 * Tiers have no country: one THB list serves every market, and turning one
 * Off closes it everywhere. So Add, Edit, Delete and Turn tier off also need
 * an admin whose markets include Thailand (`canMutateThbList`, #5287: head
 * office, a region with TH, a Thailand team), as the API's tier writes do.
 * Move to tier and Cancel stay with every Super Admin: the server scopes the
 * members list to the admin's countries.
 * A drawn part the server does not send (Left and Paid this month before
 * #4361 is live, the share that left, a tier's yearly price, cap, colour and
 * member count, a member's billing period) shows greyed as "Waiting on the
 * server", never as 0. So do Active members and New this month for an admin
 * scoped to some countries: the stats count every country, while the list
 * and the summary follow the admin's scope.
 */
export default function MembershipPage() {
  const { apiRole, isHq, canMutateThbList } = usePermissions();
  const canChange = isSuperadminApiRole(apiRole);
  const canChangeTiers = canChange && canMutateThbList;
  const qc = useQueryClient();

  // Every country's counts: read only for an admin who sees every country.
  const statsQ = useQuery({
    queryKey: STATS_KEY,
    queryFn: getMembershipStats,
    enabled: isHq,
  });
  // House rule 2 (#5547): an edit is built from this read, so every visit
  // reads it again, never from a cache another admin's save made stale.
  const tiersQ = useQuery({
    queryKey: TIERS_KEY,
    queryFn: getTierRows,
    refetchOnMount: "always",
    staleTime: 0,
  });

  // Search, status, page and the open member stay in this component, never
  // in the URL: the list shows usernames.
  const [searchInput, setSearchInput] = useState("");
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  const [status, setStatus] = useState<MemberStatusFilter>("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(DEFAULT_PAGE_SIZE);
  // Any new search or status starts at page 1 (render-time adjust, no effect).
  const filterKey = `${status}|${search}`;
  const [pagedFor, setPagedFor] = useState(filterKey);
  if (pagedFor !== filterKey) {
    setPagedFor(filterKey);
    setPage(1);
  }

  const listQuery = membersQuery({ search, status, page, pageSize });
  const membersQ = useQuery({
    queryKey: [...ROOT, "v2", "members", listQuery],
    queryFn: () => getMembershipUsers(listQuery),
    placeholderData: keepPreviousData,
  });
  const countsQuery = summaryQuery({ search, status });
  const summaryQ = useQuery({
    queryKey: [...ROOT, "v2", "summary", countsQuery],
    queryFn: () => getMembershipSummary(countsQuery),
    placeholderData: keepPreviousData,
  });

  const [openMember, setOpenMember] = useState<UserMembership | null>(null);
  const [tierEdit, setTierEdit] = useState<TierEdit | null>(null);
  const [deleting, setDeleting] = useState<TierRow | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const [done, setDone] = useState<{
    text: string;
    n: number;
    focus: boolean;
  } | null>(null);
  const doneRef = useRef<HTMLDivElement>(null);

  // A change made in a pop-up closes it; focus goes to the message, which
  // also reads it out. A change made in the open member panel keeps focus
  // in the panel: the message is still read out (role="status").
  useEffect(() => {
    if (done?.focus) doneRef.current?.focus();
  }, [done]);

  function say(text: string, { focus }: { focus: boolean }) {
    setDone((previous) => ({ text, n: (previous?.n ?? 0) + 1, focus }));
  }

  function readAgain() {
    void qc.invalidateQueries({ queryKey: ROOT });
  }

  const saveTier = useMutation({
    mutationFn: async (edit: TierEdit) => {
      const check = checkTierDraft(edit.draft, { create: edit.tier === null });
      if (!check.ok) throw new Error("unreachable: checked before saving");
      // #5547: an edit sends only what changed since the pop-up opened.
      if (edit.tier) {
        await updateTier(
          edit.tier.id,
          tierChanges(tierDraftFrom(edit.tier), check.body),
        );
      } else await createTier(check.body);
      return check.body.name;
    },
    onSuccess: async (name, edit) => {
      // House rule 2: the tiers are read again before the page says so.
      await qc.invalidateQueries({ queryKey: ROOT });
      setTierEdit(null);
      say(edit.tier ? `You saved ${name}.` : `You added ${name}.`, {
        focus: true,
      });
    },
    onError: (error) => {
      // #5535: only a 4xx is the server's answer, and its words show as they
      // came: the refusal to turn Off the tier RevenueCat maps, a 403, a body
      // the API refuses. Anything else may have saved.
      const status = errorStatus(error);
      const refused = status !== undefined && status >= 400 && status < 500;
      setTierEdit((edit) =>
        edit
          ? {
              ...edit,
              serverError: refused
                ? getApiErrorMessage(error, NO_ANSWER)
                : SAVE_UNCONFIRMED,
            }
          : edit,
      );
      if (!refused) readAgain();
    },
  });

  const removeTier = useMutation({
    mutationFn: (tier: TierRow) => deleteTier(tier.id),
    onSuccess: (_data, tier) => {
      setDeleting(null);
      say(`You deleted ${tier.name}.`, { focus: true });
      readAgain();
    },
    onError: (error, tier) => {
      const words = getApiErrorMessage(error, NO_ANSWER);
      if (errorStatus(error) === 409) {
        setDeleting(null);
        setBlocked({
          tier,
          reason: words,
          // #4367 OD1: RevenueCat maps this tier, so members are not the reason.
          kind:
            errorCode(error) === ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE
              ? "revenuecat"
              : "members",
          error: null,
        });
        return;
      }
      setDeleteError(words);
    },
  });

  const turnOff = useMutation({
    mutationFn: (tier: TierRow) => updateTier(tier.id, { is_active: false }),
    onSuccess: (_data, tier) => {
      setBlocked(null);
      say(`You turned ${tier.name} off.`, { focus: true });
      readAgain();
    },
    onError: (error) =>
      setBlocked((current) =>
        current
          ? { ...current, error: getApiErrorMessage(error, NO_ANSWER) }
          : current,
      ),
  });

  function onSaveTier() {
    if (!tierEdit) return;
    const check = checkTierDraft(tierEdit.draft, {
      create: tierEdit.tier === null,
    });
    if (!check.ok) {
      setTierEdit({ ...tierEdit, errors: check.errors, serverError: null });
      return;
    }
    if (
      tierEdit.tier &&
      Object.keys(tierChanges(tierDraftFrom(tierEdit.tier), check.body))
        .length === 0
    ) {
      // #5547: nothing changed, so nothing is sent.
      setTierEdit(null);
      say(tierUnchangedWords(tierEdit.tier.name), { focus: true });
      return;
    }
    const edit = { ...tierEdit, errors: {}, serverError: null };
    setTierEdit(edit);
    saveTier.mutate(edit);
  }

  function onMemberChanged(change: MemberChange) {
    const name = memberName(change.member) ?? change.member.userId;
    if (change.kind === "tier") {
      setOpenMember({
        ...change.member,
        tierId: change.tier.id,
        tierName: change.tier.name,
      });
      say(`You moved ${name} to ${change.tier.name}.`, { focus: false });
    } else {
      setOpenMember({
        ...change.member,
        status: "cancelled",
        autoRenew: false,
      });
      say(`You cancelled ${name}'s membership.`, { focus: false });
    }
    readAgain();
  }

  const tiers = tiersQ.data ?? [];

  let body: ReactNode;
  if ((isHq && statsQ.isError) || tiersQ.isError) {
    body = (
      <StateBlock
        variant="error"
        what="the membership tiers and members"
        reason={getApiErrorMessage(
          tiersQ.isError ? tiersQ.error : statsQ.error,
          NO_ANSWER,
        )}
        onRetry={() => {
          // A refetch ignores `enabled`: never read every country's counts
          // for a scoped admin.
          if (isHq) void statsQ.refetch();
          void tiersQ.refetch();
          void membersQ.refetch();
          void summaryQ.refetch();
        }}
      />
    );
  } else if ((isHq && statsQ.isPending) || tiersQ.isPending) {
    body = <PageLoading />;
  } else {
    const filtered = search !== "" || status !== "";
    body = (
      <>
        <Frames
          stats={isHq ? (statsQ.data ?? null) : null}
          summaryQ={summaryQ}
        />
        <TiersTable
          tiers={tiers}
          canChange={canChangeTiers}
          outsideThailand={canChange && !canMutateThbList}
          onAdd={() =>
            setTierEdit({
              tier: null,
              draft: emptyTierDraft(),
              errors: {},
              serverError: null,
            })
          }
          onEdit={(tier) =>
            setTierEdit({
              tier,
              draft: tierDraftFrom(tier),
              errors: {},
              serverError: null,
            })
          }
          onDelete={(tier) => {
            setDeleteError(null);
            setDeleting(tier);
          }}
        />
        <MembersSection>
          <FilterBar
            searchLabel="Search members"
            searchPlaceholder="Name or email"
            searchValue={searchInput}
            onSearchChange={setSearchInput}
            filters={[
              {
                label: "Status",
                value: status,
                options: MEMBER_STATUS_OPTIONS,
                onChange: (value) => setStatus(parseMemberStatus(value)),
              },
            ]}
          />
          <div
            aria-busy={membersQ.isFetching}
            className="flex min-w-0 flex-col"
          >
            {membersQ.isPending ||
            // The last list's answer stays on screen while this one loads;
            // its emptiness is not this list's (#5812 review r3, M1).
            (membersQ.isPlaceholderData && membersQ.data.total === 0) ? (
              <RowsLoading />
            ) : membersQ.isError ? (
              <StateBlock
                variant="error"
                what="members"
                reason={getApiErrorMessage(membersQ.error, NO_ANSWER)}
                onRetry={() => void membersQ.refetch()}
              />
            ) : membersQ.data.total === 0 ? (
              filtered ? (
                <StateBlock
                  variant="empty"
                  title="No members match this search"
                  text="Check the name or email, or pick another status."
                  onClearFilters={() => {
                    setSearchInput("");
                    settleSearch("");
                    setStatus("");
                  }}
                />
              ) : (
                <StateBlock
                  variant="empty"
                  title="No member is on a paid tier yet"
                  text="Members buy a tier in the app. They show here from their first payment."
                />
              )
            ) : (
              <MembersTable
                rows={membersQ.data.data}
                selectedId={openMember?.userId ?? null}
                onView={setOpenMember}
                pager={{
                  page,
                  pageSize: pageSize,
                  total: membersQ.data.total,
                  onPageChange: setPage,
                  onPageSizeChange: (size: number) => {
                    setPageSize(size);
                    setPage(1);
                  },
                }}
              />
            )}
          </div>
        </MembersSection>
      </>
    );
  }

  return (
    <div className="relative flex min-w-0 flex-col gap-6">
      <PageHeader
        title="Membership"
        icon="star"
        tile="accent"
        subtitle={SUBTITLE}
        sample={!isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL)}
      />
      {done ? (
        <Notice key={done.n} ref={doneRef} tabIndex={-1} tone="confirmation">
          {done.text}
        </Notice>
      ) : null}
      {body}
      <DetailPanelDock>
        <MemberPanel
          member={openMember}
          tiers={tiers}
          canChange={canChange}
          onClose={() => setOpenMember(null)}
          onChanged={onMemberChanged}
        />
      </DetailPanelDock>
      {tierEdit ? (
        <TierDialog
          editing={
            tierEdit.tier
              ? { name: tierEdit.tier.name, members: tierEdit.tier.members }
              : null
          }
          draft={tierEdit.draft}
          onDraftChange={(draft) => setTierEdit({ ...tierEdit, draft })}
          errors={tierEdit.errors}
          serverError={tierEdit.serverError}
          busy={saveTier.isPending}
          onSave={onSaveTier}
          onClose={() => setTierEdit(null)}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `Delete ${deleting.name}?` : ""}
        consequence="Nobody can buy it again and it leaves this list. This cannot be undone."
        confirmLabel="Delete tier"
        tone="danger"
        busy={removeTier.isPending}
        error={deleteError}
        onConfirm={() => {
          if (!deleting) return;
          setDeleteError(null);
          removeTier.mutate(deleting);
        }}
        onCancel={() => setDeleting(null)}
      />
      {blocked ? (
        <DeleteBlockedDialog
          tierName={blocked.tier.name}
          reason={blocked.reason}
          kind={blocked.kind}
          canTurnOff={canChangeTiers && blocked.tier.isOn}
          busy={turnOff.isPending}
          error={blocked.error}
          onTurnOff={() => {
            setBlocked({ ...blocked, error: null });
            turnOff.mutate(blocked.tier);
          }}
          onClose={() => setBlocked(null)}
        />
      ) : null}
    </div>
  );
}

const MEMBERS_HEADING_ID = "membership-members-heading";

function MembersSection({ children }: { children: ReactNode }) {
  return (
    <section
      aria-labelledby={MEMBERS_HEADING_ID}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2
          id={MEMBERS_HEADING_ID}
          className="text-ggc-card-title text-ggc-ink m-0 font-bold"
        >
          Members on a paid tier
        </h2>
        <p className="text-ggc-body text-ggc-ink-muted m-0">Newest first.</p>
      </div>
      {children}
    </section>
  );
}

function RowsLoading() {
  return (
    <StateBlock
      variant="loading"
      shape="rows"
      count={5}
      label="Loading members"
    />
  );
}

/** Board 1F: grey blocks in the shape of the frames, the tiers and the rows. */
function PageLoading() {
  return (
    <>
      <StateBlock
        variant="loading"
        shape="frames"
        count={4}
        label="Loading the membership frames"
      />
      <StateBlock
        variant="loading"
        shape="rows"
        count={1}
        label="Loading the tiers"
      />
      <MembersSection>
        <div aria-busy="true" className="flex min-w-0 flex-col">
          <RowsLoading />
        </div>
      </MembersSection>
    </>
  );
}

/**
 * The four frames. Active members and New this month come from the stats,
 * which count every country: with no stats (a country-scoped admin) they
 * show greyed as "Waiting on the server". Left and Paid this month come from
 * the #4361 summary, which takes the list's filters and the admin's scope. A
 * summary route that answers 404 is not live yet: those two frames show
 * greyed too. Two rows of two, one per read, so a part that waits greys
 * whole frames and the grid never leaves one frame alone on a row.
 */
function Frames({
  stats,
  summaryQ,
}: {
  stats: Parameters<typeof memberFrames>[0];
  summaryQ: UseQueryResult<AdminV2SummaryResponse<AdminV2MembershipSummary>>;
}) {
  const head = stats ? (
    <SummaryFrames totals={memberFrames(stats)} />
  ) : (
    <StateBlock variant="waiting">
      <SummaryFrames totals={memberFrames(null)} />
    </StateBlock>
  );
  let month: ReactNode;
  if (summaryQ.isSuccess) {
    // The board draws the share that left ("2.4%"); the summary serves the
    // count only, so the share shows greyed.
    const totals = monthFrames(summaryQ.data.summary).map((total) =>
      total.label === LEFT_THIS_MONTH
        ? {
            ...total,
            foot: (
              <StateBlock variant="waiting">
                <span>{`${EMPTY_VALUE}% of members`}</span>
              </StateBlock>
            ),
          }
        : total,
    );
    month = <SummaryFrames totals={totals} />;
  } else if (summaryQ.isPending) {
    month = (
      <StateBlock
        variant="loading"
        shape="frames"
        count={2}
        label="Loading this month's counts"
      />
    );
  } else if (errorStatus(summaryQ.error) === 404) {
    month = (
      <StateBlock variant="waiting">
        <SummaryFrames totals={monthFrames(null)} />
      </StateBlock>
    );
  } else {
    month = (
      <StateBlock
        variant="error"
        what="this month's counts"
        reason={getApiErrorMessage(summaryQ.error, NO_ANSWER)}
        onRetry={() => void summaryQ.refetch()}
      />
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {head}
      {month}
    </div>
  );
}
