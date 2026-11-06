"use client";

import { useSearchParams } from "next/navigation";
import { useId, useState, type Dispatch, type SetStateAction } from "react";

import { useNowMs } from "@/components/flash-sale/useNowMs";
import { usePermissions } from "@/hooks/usePermissions";
import { isAdminApiConfigured } from "@/lib/adminApiMode";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { meetsApiRoleFloor } from "@/lib/rbac";

import { useDebouncedState } from "../member/useDebounced";
import PageHeader from "../PageHeader";
import Notice from "../ui/Notice";
import { isRefusal } from "../ui/refusal";
import StateBlock from "../ui/StateBlock";
import Toast, { type ToastMessage } from "../ui/Toast";
import ChatList, { type ListPause } from "./ChatList";
import ChatView from "./ChatView";
import {
  INBOX_VIEWS,
  isSearchProblem,
  isSearchTimeout,
  parseView,
  searchToSend,
  viewHref,
  type ReplyAttempt,
} from "./inboxModel";
import { useInAppChatOn, useInboxList, useInboxSummary } from "./useInboxData";

const SUBTITLE = "Member messages from the app, LINE and Messenger.";

/**
 * Page 12 · Customer inbox (#4275). Behind NEXT_PUBLIC_ADMIN_DESIGN_MIX=
 * customer-inbox; the classic page stays with the piece off.
 *
 * Boards (approved 24 Oct 2026): 1A all chats; 1B the More menu; 1C a chat
 * marked as following; 1D alerts muted; 1E block with a reason; 1F link a
 * LINE chat; 1G a reply that did not send; 1H quick answers; 1I Waiting; 1J
 * loading; 1K no one waiting; 1L could not load, drawn in the list column so
 * the open chat, its reply and the search box stay (review r4, M2); 1M in-app
 * chat switched off.
 *
 * Reads are `viewer` + inbox:view; every change is `support` + inbox:manage,
 * so a viewer reads the chats with no menu, reply box, note box or link
 * step. Chats never close, so no role has a Close. The views are in the URL
 * (`?view=`); the open chat and the search stay in this component.
 */
export default function CustomerInboxPage() {
  const params = useSearchParams();
  const view = parseView(params.get("view"));
  const { apiRole, can } = usePermissions();
  const mayWrite =
    can("inbox:manage") &&
    meetsApiRoleFloor(apiRole, "support", () => can("inbox:manage"));
  // `GET /admin/members/lookup` admits Support and up (or the Accountant),
  // never a custom role, so no permission callback (review r1, M2).
  const mayLookUp = meetsApiRoleFloor(apiRole, "support");
  const sample = !isAdminApiConfigured(process.env.NEXT_PUBLIC_API_URL);

  const [searchText, setSearchText] = useState("");
  // The last search the server can take. Past 100 characters the list keeps
  // it, rather than dropping to every chat under an invalid box (review r1, L5).
  const [validSearch, setValidSearch] = useState("");
  const wanted = searchToSend(searchText);
  const [search] = useDebouncedState(validSearch);
  const listQ = useInboxList(view, search);

  function changeSearch(text: string) {
    setSearchText(text);
    const next = searchToSend(text);
    if (!next.problem) setValidSearch(next.search);
  }
  const searchId = useId();
  // Clear filters leaves with the empty state: focus goes back to the box.
  function clearSearch() {
    changeSearch("");
    document.getElementById(searchId)?.focus();
  }
  const summaryQ = useInboxSummary(view);
  const chatOn = useInAppChatOn();
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // The last reply tried per chat, kept across chats so Try again reuses
  // its key (`client_request_id`).
  const [attempts, setAttempts] = useState<Record<string, ReplyAttempt>>({});
  // Each chat's unsent reply, kept the same way: opening another chat, or a
  // list read that fails, never throws the admin's words away (review r4,
  // M2).
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  // When Show more chats last failed. The query forgets which read failed
  // once the next one starts (the 15 s poll), so the column would say the
  // poll failed while it is still running (review r4, M1).
  const [moreFailedAt, setMoreFailedAt] = useState(0);
  // "waiting 3 h 12 m" moves on by itself between reads.
  const now = useNowMs(30_000);

  /** Sets one chat's unsent reply; an empty reply leaves no entry. */
  function draftSetter(threadId: string): Dispatch<SetStateAction<string>> {
    return (next) =>
      setDrafts((current) => {
        const before = current[threadId] ?? "";
        const value = typeof next === "function" ? next(before) : next;
        if (value === before) return current;
        const rest = { ...current };
        if (value) rest[threadId] = value;
        else delete rest[threadId];
        return rest;
      });
  }

  // A count read that failed drops the number rather than keep an old one:
  // it is read only on a view change and after a change (review r5, L4).
  const allCount = summaryQ.isError
    ? undefined
    : summaryQ.data?.summary.counts.all;
  const tabs = INBOX_VIEWS.map((item) => ({
    label:
      item.key === "all" && typeof allCount === "number"
        ? `All (${allCount})`
        : item.label,
    href: viewHref(item.key),
    current: item.key === view,
  }));

  const rows = listQ.data?.pages.flatMap((page) => page.items) ?? [];
  // Past one page the list stops polling (useInboxList); the column says so.
  const pages = listQ.data?.pages.length ?? 0;
  const loading = listQ.isPending;
  const reason = listQ.isError ? getApiErrorMessage(listQ.error) : "";
  // The first read for this view and search failed: the list column says why
  // (board 1L), and the open chat, its reply and the search box stay, so the
  // admin can change the words (review r4, M2). A refusal (403) and the
  // search's own refusal (400) or time cap have no Try again: the same read
  // gets the same answer. A refusal on a later read takes the chats off the
  // screen too, as on a first read (review r5, L5).
  const listFailed = listQ.isError && (!listQ.data || isRefusal(listQ.error));
  const failure = listFailed
    ? {
        words: reason,
        retry:
          isRefusal(listQ.error) || isSearchProblem(listQ.error, search)
            ? null
            : () => void listQ.refetch(),
      }
    : null;
  // A read that failed while the chats stay on screen: Show more chats, or a
  // poll or Refresh list (review r4, M1). Each line names the read that
  // failed, never one still running.
  const shownFailed = listQ.isError && !listFailed;
  const moreFailed =
    shownFailed &&
    ((listQ.isFetchNextPageError && !listQ.isFetchingNextPage) ||
      moreFailedAt === listQ.errorUpdatedAt);
  let paused: ListPause | null = null;
  // A search past the time cap is not polled again (useInboxList).
  if (shownFailed && isSearchTimeout(listQ.error, search)) paused = "search";
  else if (pages > 1) paused = "pages";

  // The open chat stays open when it leaves the list (a reply moves it out of
  // Waiting), so an answer never closes the chat under the admin.
  const open = openId;
  // The boards' 820px, fixed: chats never close, so a chat, the list and the
  // member card each scroll inside it, and the reply box stays in view
  // (review r2, M1). While the list reads, only its own list container in
  // ChatList is busy, never the open chat (review r5, L3).
  const body = (
    <div className="rounded-ggc-2xl border-ggc-line flex h-[820px] overflow-hidden border">
      <ChatList
        view={view}
        rows={rows}
        loading={loading}
        failure={failure}
        searchId={searchId}
        searchText={searchText}
        onSearchText={changeSearch}
        searchProblem={wanted.problem}
        searching={Boolean(search)}
        openId={open}
        onOpen={setOpenId}
        hasMore={Boolean(listQ.hasNextPage)}
        loadingMore={listQ.isFetchingNextPage}
        onMore={async () => {
          const result = await listQ.fetchNextPage();
          if (result.isFetchNextPageError) {
            setMoreFailedAt(result.errorUpdatedAt);
          }
        }}
        moreProblem={moreFailed ? `Could not load more chats. ${reason}` : null}
        refreshProblem={
          shownFailed && !moreFailed
            ? `Could not refresh the list. ${reason}`
            : null
        }
        paused={paused}
        refreshing={listQ.isRefetching}
        onRefresh={() => void listQ.refetch()}
        now={now}
      />
      {open ? (
        <ChatView
          key={open}
          threadId={open}
          mayWrite={mayWrite}
          mayLookUp={mayLookUp}
          chatOn={chatOn}
          now={now}
          attempt={attempts[open] ?? null}
          onAttempt={(attempt) =>
            setAttempts((current) => {
              const next = { ...current };
              if (attempt) next[open] = attempt;
              else delete next[open];
              return next;
            })
          }
          draft={drafts[open] ?? ""}
          setDraft={draftSetter(open)}
          onToast={setToast}
        />
      ) : loading || listFailed ? (
        // The list never answered (or is still reading): the list column
        // says why, and this side stays empty rather than saying nothing
        // matched (review r3, L1).
        <div
          aria-hidden="true"
          className="border-ggc-line flex min-w-0 flex-auto border-l"
        />
      ) : (
        <div className="flex min-w-0 flex-auto items-center justify-center p-6">
          {rows.length === 0 ? (
            <StateBlock
              variant="empty"
              title={
                search
                  ? "No chat matches this search"
                  : view === "waiting"
                    ? "Every member has an answer"
                    : "No chats yet"
              }
              text={
                search
                  ? "Check the spelling, or search by User ID."
                  : "New messages show up here."
              }
              onClearFilters={search ? clearSearch : undefined}
            />
          ) : (
            <StateBlock
              variant="empty"
              title="Pick a chat"
              text="Open a chat from the list to read it and reply."
            />
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Customer inbox"
        icon="chat"
        subtitle={SUBTITLE}
        sample={sample}
        tabs={tabs}
        tabsLabel="Chat views"
      />
      {chatOn === false ? (
        <Notice tone="rule">
          <strong>In-app chat is switched off.</strong> Members can’t write to
          us in the app, and in-app replies don’t send. LINE and Messenger still
          work.
        </Notice>
      ) : null}
      {body}
      <Toast message={toast} onClose={() => setToast(null)} />
    </div>
  );
}
