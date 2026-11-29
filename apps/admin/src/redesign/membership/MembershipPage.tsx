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
import ErrorLine from "../ui/ErrorLine";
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
  type TierDraft,
  type TierDraftField,
  type TierRow,
} from "./membershipModel";
import TierDialog from "./TierDialog";
import TiersTable from "./TiersTable";
import { useAddressView } from "../ui/useAddressView";
import {
  membersPagePatch,
  membersSizePatch,
  membersStatusPatch,
  membersViewCorrection,
  parseMembersPageSize,
  parseMembersStatus,
} from "./membershipAddress";

const SUBTITLE =
  "Paid membership tiers, what each one gives, and who is on them.";
const NO_ANSWER = "The server did not answer. Try again in a moment.";
const LIST_HREF = "/membership";

/** Every read on this page sits under the classic page's root key. */
const ROOT = ["admin", "membership"] as const;
const STATS_KEY = [...ROOT, "stats"] as const;
const TIERS_KEY = [...ROOT, "v2", "tiers"] as const;

type TierEdit = {
  /** Null for Add a tier. */
  tier: TierRow | null;
  draft: TierDraft;
  errors: Partial<Record<TierDraftField, string>>;
};

type Blocked = {
  tier: TierRow;
  reason: string;
  kind: DeleteBlockedKind;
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

  // The search stays in this component, never in the URL: the list shows
  // usernames. Status, page, Show and the open member's id are in the address
  // (#5707 S13, 1B and the founder's ruling of 28 Nov 2026): fixed words,
  // numbers and an id, never a name or an email.
  const address = useAddressView();
  const { replace, openRecord, closeRecord, dropRecord } = address;
  const status = parseMembersStatus(address.params);
  const pageSize = parseMembersPageSize(address.params);
  const [searchInput, setSearchInput] = useState("");
  const [search, settleSearch] = useDebouncedState(searchInput.trim());
  // The address page was chosen under one search. The render after a new
  // search still has the old address page, so it reads page 1 (a flag set
  // during that render never reaches the committed one). The old page stays
  // ignored until the address page changes. A deep link's page stays.
  const [pageSearch, setPageSearch] = useState(search);
  const [seenPage, setSeenPage] = useState(address.page);
  if (address.page !== seenPage) {
    setSeenPage(address.page);
    setPageSearch(search);
  }
  const page = pageSearch === search ? address.page : 1;

  useEffect(() => {
    const patch = membersViewCorrection(address.params);
    if (Object.keys(patch).length > 0) replace(patch);
  }, [address.params, replace]);

  // The first run is the address the page opened on. A later search only
  // drops the page. The typed words are not written.
  const searchSeen = useRef<string | null>(null);
  useEffect(() => {
    if (searchSeen.current === search) return;
    const first = searchSeen.current === null;
    searchSeen.current = search;
    if (first) return;
    replace(membersPagePatch(1));
  }, [search, replace]);

  const listQuery = membersQuery({ search, status, page, pageSize });
  const membersQ = useQuery({
    queryKey: [...ROOT, "v2", "members", listQuery],
    queryFn: () => getMembershipUsers(listQuery),
    placeholderData: keepPreviousData,
  });
  // A deep link or Back to a page the list no longer fills steps back to
  // page 1 once the read has settled.
  const stalePage =
    membersQ.isSuccess &&
    !membersQ.isPlaceholderData &&
    page > 1 &&
    membersQ.data.data.length === 0;
  useEffect(() => {
    if (stalePage) replace(membersPagePatch(1));
  }, [stalePage, replace]);
  const countsQuery = summaryQuery({ search, status });
  const summaryQ = useQuery({
    queryKey: [...ROOT, "v2", "summary", countsQuery],
    queryFn: () => getMembershipSummary(countsQuery),
    placeholderData: keepPreviousData,
  });

  // The member the panel shows. The address names the member; this row is
  // the one the admin opened or changed, so a re-read that no longer lists
  // them (a new filter, a tier move, a cancel) cannot close the panel under
  // the admin.
  const [heldMember, setHeldMember] = useState<UserMembership | null>(null);
  const openId = address.openId;
  const listed =
    openId === null
      ? null
      : (membersQ.data?.data.find((row) => row.userId === openId) ?? null);
  const [seenOpenId, setSeenOpenId] = useState(openId);
  if (seenOpenId !== openId) {
    setSeenOpenId(openId);
    if (openId === null) setHeldMember(null);
  }
  if (listed !== null && heldMember?.userId !== openId) {
    setHeldMember(listed);
  }
  const openMember =
    openId === null
      ? null
      : heldMember?.userId === openId
        ? heldMember
        : listed;
  const answered = membersQ.isSuccess && !membersQ.isPlaceholderData;
  const missingOpen =
    answered && openId !== null && openMember === null ? openId : null;
  useEffect(() => {
    if (missingOpen !== null) dropRecord(missingOpen);
  }, [missingOpen, dropRecord]);
  const [tierEdit, setTierEdit] = useState<TierEdit | null>(null);
  const pendingEdit = useRef<TierEdit | null>(null);
  const [deleting, setDeleting] = useState<TierRow | null>(null);
  const [deleteProblem, setDeleteProblem] = useState<unknown>(null);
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
      // #5535: only a 4xx is a finished answer. Anything else may have saved,
      // so the tiers are read again while the kit says so in the pop-up.
      const status = errorStatus(error);
      const refused = status !== undefined && status >= 400 && status < 500;
      if (!refused) readAgain();
    },
  });

  function sendSave(edit: TierEdit) {
    pendingEdit.current = edit;
    saveTier.mutate(edit);
  }

  function replaySave() {
    const edit = pendingEdit.current;
    if (!edit || saveTier.isPending) return;
    saveTier.mutate(edit);
  }

  function reloadTiers() {
    void qc.invalidateQueries({ queryKey: TIERS_KEY });
  }

  const removeTier = useMutation({
    mutationFn: (tier: TierRow) => deleteTier(tier.id),
    onSuccess: (_data, tier) => {
      setDeleting(null);
      say(`You deleted ${tier.name}.`, { focus: true });
      readAgain();
    },
    onError: (error, tier) => {
      if (errorStatus(error) === 409) {
        setDeleting(null);
        setDeleteProblem(null);
        turnOff.reset();
        setBlocked({
          tier,
          reason: getApiErrorMessage(error, NO_ANSWER),
          // #4367 OD1: RevenueCat maps this tier, so members are not the reason.
          kind:
            errorCode(error) === ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE
              ? "revenuecat"
              : "members",
        });
        return;
      }
      setDeleteProblem(error);
    },
  });

  function replayDelete() {
    if (!deleting || removeTier.isPending) return;
    removeTier.mutate(deleting);
  }

  const turnOff = useMutation({
    mutationFn: (tier: TierRow) => updateTier(tier.id, { is_active: false }),
    onSuccess: (_data, tier) => {
      setBlocked(null);
      say(`You turned ${tier.name} off.`, { focus: true });
      readAgain();
    },
  });

  function replayTurnOff() {
    if (!blocked || turnOff.isPending) return;
    turnOff.mutate(blocked.tier);
  }

  function onSaveTier() {
    if (!tierEdit) return;
    const check = checkTierDraft(tierEdit.draft, {
      create: tierEdit.tier === null,
    });
    if (!check.ok) {
      saveTier.reset();
      setTierEdit({ ...tierEdit, errors: check.errors });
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
    const edit = { ...tierEdit, errors: {} };
    setTierEdit(edit);
    sendSave(edit);
  }

  function onMemberChanged(change: MemberChange) {
    const name = memberName(change.member) ?? change.member.userId;
    if (change.kind === "tier") {
      setHeldMember({
        ...change.member,
        tierId: change.tier.id,
        tierName: change.tier.name,
      });
      say(`You moved ${name} to ${change.tier.name}.`, { focus: false });
    } else {
      setHeldMember({
        ...change.member,
        status: "cancelled",
        autoRenew: false,
      });
      say(`You cancelled ${name}'s membership.`, { focus: false });
    }
    readAgain();
  }

  const tiers = tiersQ.data ?? [];

  function retryPage() {
    // A refetch ignores `enabled`: never read every country's counts
    // for a scoped admin.
    if (isHq) void statsQ.refetch();
    void tiersQ.refetch();
    void membersQ.refetch();
    void summaryQ.refetch();
  }

  const pageFailed = (isHq && statsQ.isError) || tiersQ.isError;
  const pageWaiting =
    !pageFailed && ((isHq && statsQ.isPending) || tiersQ.isPending);

  let body: ReactNode;
  if (pageFailed || pageWaiting) {
    body = (
      <>
        {pageWaiting ? <PageLoading /> : null}
        <ErrorLine
          error={
            pageFailed ? (tiersQ.isError ? tiersQ.error : statsQ.error) : null
          }
          op="read"
          about="Could not load the membership tiers and members."
          onRetry={retryPage}
          onReload={retryPage}
          listHref={LIST_HREF}
        />
      </>
    );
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
          onAdd={() => {
            saveTier.reset();
            setTierEdit({
              tier: null,
              draft: emptyTierDraft(),
              errors: {},
            });
          }}
          onEdit={(tier) => {
            saveTier.reset();
            setTierEdit({
              tier,
              draft: tierDraftFrom(tier),
              errors: {},
            });
          }}
          onDelete={(tier) => {
            setDeleteProblem(null);
            removeTier.reset();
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
                onChange: (value) =>
                  replace(membersStatusPatch(parseMemberStatus(value))),
              },
            ]}
          />
          <div
            aria-busy={membersQ.isFetching}
            className="flex min-w-0 flex-col"
          >
            {membersQ.isPending ||
            membersQ.isError ||
            // The last list's answer stays on screen while this one loads;
            // its emptiness is not this list's (#5812 review r3, M1).
            (membersQ.isPlaceholderData && membersQ.data.total === 0) ? (
              <>
                {membersQ.isError ? null : <RowsLoading />}
                <ErrorLine
                  error={membersQ.isError ? membersQ.error : null}
                  op="read"
                  about="Could not load members."
                  onRetry={() => void membersQ.refetch()}
                  onReload={() => void membersQ.refetch()}
                  listHref={LIST_HREF}
                />
              </>
            ) : membersQ.data.total === 0 ? (
              filtered ? (
                <StateBlock
                  variant="empty"
                  title="No members match this search"
                  text="Check the name or email, or pick another status."
                  onClearFilters={() => {
                    setSearchInput("");
                    settleSearch("");
                    replace(membersStatusPatch(""));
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
                onView={(row) => {
                  setHeldMember(row);
                  openRecord(row.userId);
                }}
                pager={{
                  page,
                  pageSize: pageSize,
                  total: membersQ.data.total,
                  onPageChange: (next: number) =>
                    replace(membersPagePatch(next)),
                  onPageSizeChange: (size: number) =>
                    replace(membersSizePatch(size)),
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
        icon="membership"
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
          onClose={() => closeRecord()}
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
          failure={saveTier.error}
          busy={saveTier.isPending}
          onRetry={replaySave}
          onReload={reloadTiers}
          onCheck={reloadTiers}
          onSave={onSaveTier}
          onClose={() => {
            saveTier.reset();
            setTierEdit(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        title={deleting ? `Delete ${deleting.name}?` : ""}
        consequence="Nobody can buy it again and it leaves this list. This cannot be undone."
        confirmLabel="Delete tier"
        tone="danger"
        busy={removeTier.isPending}
        failure={
          <ErrorLine
            error={deleteProblem}
            op="write"
            about="Could not delete this tier."
            onRetry={replayDelete}
            onReload={reloadTiers}
            onCheck={reloadTiers}
            listHref={LIST_HREF}
          />
        }
        onConfirm={() => {
          if (!deleting) return;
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
          failure={
            <ErrorLine
              error={turnOff.error}
              op="write"
              about="Could not turn this tier off."
              onRetry={replayTurnOff}
              onReload={reloadTiers}
              onCheck={() => {
                void qc.invalidateQueries({ queryKey: ROOT });
              }}
              listHref={LIST_HREF}
            />
          }
          onTurnOff={() => {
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
  } else {
    const monthMissing = errorStatus(summaryQ.error) === 404;
    month = (
      <>
        {summaryQ.isPending ? (
          <StateBlock
            variant="loading"
            shape="frames"
            count={2}
            label="Loading this month's counts"
          />
        ) : monthMissing ? (
          <StateBlock variant="waiting">
            <SummaryFrames totals={monthFrames(null)} />
          </StateBlock>
        ) : null}
        <ErrorLine
          error={summaryQ.isError && !monthMissing ? summaryQ.error : null}
          op="read"
          about="Could not load this month's counts."
          onRetry={() => void summaryQ.refetch()}
          onReload={() => void summaryQ.refetch()}
          listHref={LIST_HREF}
        />
      </>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {head}
      {month}
    </div>
  );
}
