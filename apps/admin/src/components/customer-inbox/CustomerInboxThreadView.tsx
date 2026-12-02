"use client";

import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { SUPPORT_STAFF_TEXT_MAX } from "@gogocash/contracts";

import Badge from "@/components/ui/badge/Badge";
import { ControlButton, ControlInput } from "@/components/ui/control/Control";
import apiClient from "@/lib/api";
import { formatDateTime } from "@/lib/dateFormat";
import { latestCustomerMessageId } from "@/lib/supportAiDraftModel";

import AiDraftPanel from "./AiDraftPanel";
import CustomerInboxMessageItem from "./CustomerInboxMessageItem";
import {
  CHANNEL_LABELS,
  CUSTOMER_INBOX_PAGE_SIZE,
  CUSTOMER_INBOX_THREAD_POLL_MS,
  canLinkThread,
  customerInboxKeys,
  describeInboxError,
  describeSendResult,
  messengerWindow,
  newClientRequestId,
  threadMemberLabel,
  threadStatusBadge,
  threadUserId,
  userPageHref,
  type InboxErrorState,
  type InboxNotice,
} from "./customerInboxModel";

type Compose = { key: string | undefined; attempted: boolean };

function freshCompose(): Compose {
  return { key: newClientRequestId(), attempted: false };
}

/**
 * The open thread: header (channel, member, status), context, messages with
 * "Load earlier", Mark read / Close, and the reply composer. Mounted with
 * `key={threadId}` so switching threads resets the draft and its request key.
 */
export default function CustomerInboxThreadView({
  threadId,
  canManage,
}: {
  threadId: string;
  canManage: boolean;
}) {
  const queryClient = useQueryClient();
  const composerId = useId();
  const [draft, setDraft] = useState("");
  const [compose, setCompose] = useState<Compose>(freshCompose);
  const [linkUserId, setLinkUserId] = useState("");
  const [notice, setNotice] = useState<InboxNotice | null>(null);
  const [actionError, setActionError] = useState<InboxErrorState | null>(null);

  const threadQuery = useInfiniteQuery({
    queryKey: customerInboxKeys.thread(threadId),
    queryFn: ({ pageParam }) =>
      apiClient.getCustomerInboxThread(threadId, {
        before: pageParam,
        limit: CUSTOMER_INBOX_PAGE_SIZE,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.next_before ?? undefined,
    refetchInterval: CUSTOMER_INBOX_THREAD_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
    staleTime: 0,
  });

  const pages = threadQuery.data?.pages;
  const detail = pages?.[0];
  // Each page is oldest-first; page 0 is the newest, so older pages go on top.
  const messages = useMemo(
    () => (pages ? [...pages].reverse().flatMap((page) => page.messages) : []),
    [pages],
  );

  const refreshInbox = () =>
    queryClient.invalidateQueries({ queryKey: customerInboxKeys.all });

  function begin() {
    setNotice(null);
    setActionError(null);
  }

  const send = useMutation({
    mutationFn: (input: { body: string; key: string | undefined }) =>
      apiClient.sendCustomerInboxReply(threadId, input.body, input.key),
    onSuccess: (result) => {
      setDraft("");
      setCompose(freshCompose());
      setNotice(describeSendResult(result));
      void refreshInbox();
    },
    // The request key is kept, so pressing Send again is a safe retry.
    onError: (error) => setActionError(describeInboxError(error, "send")),
  });

  const close = useMutation({
    mutationFn: () => apiClient.closeCustomerInboxThread(threadId),
    onSuccess: () => {
      setNotice({
        tone: "success",
        text: "Thread closed. A new customer message re-opens it.",
      });
      void refreshInbox();
    },
    onError: (error) => setActionError(describeInboxError(error, "close")),
  });

  const markRead = useMutation({
    mutationFn: () => apiClient.markCustomerInboxThreadRead(threadId),
    onSuccess: () => {
      setNotice({ tone: "success", text: "Marked as read." });
      void refreshInbox();
    },
    onError: (error) => setActionError(describeInboxError(error, "read")),
  });

  const link = useMutation({
    mutationFn: (userId: string) =>
      apiClient.linkCustomerInboxThread(threadId, userId),
    onSuccess: () => {
      setLinkUserId("");
      setNotice({ tone: "success", text: "Thread linked to the member." });
      void refreshInbox();
    },
    onError: (error) => setActionError(describeInboxError(error, "link")),
  });

  if (threadQuery.isPending) {
    return (
      <p
        className="text-head-sm text-gray-600 dark:text-gray-400"
        aria-busy="true"
      >
        Loading thread…
      </p>
    );
  }

  if (!detail) {
    const state = describeInboxError(threadQuery.error, "thread");
    return (
      <div role="alert" className="space-y-2">
        <p className="text-head-sm font-medium text-red-600 dark:text-red-300">
          {state.title}
        </p>
        <p className="text-head-sm-desc text-red-600 dark:text-red-300">
          {state.detail}
        </p>
        <ControlButton
          size="S"
          role="secondary"
          onClick={() => void threadQuery.refetch()}
        >
          Try again
        </ControlButton>
      </div>
    );
  }

  const { thread, snapshot } = detail;
  // "Now" is the time of the last successful poll (every 5s), which keeps
  // render pure and re-evaluates the time-based banners on every refresh.
  const now = threadQuery.dataUpdatedAt;
  const status = threadStatusBadge(thread.status);
  const userHref = userPageHref(threadUserId(thread));
  const replyWindow = messengerWindow(thread, now);
  const busy =
    send.isPending || close.isPending || markRead.isPending || link.isPending;
  const blockedUntil =
    thread.supportBlockedUntil && Date.parse(thread.supportBlockedUntil) > now
      ? thread.supportBlockedUntil
      : null;
  const pollFailed = threadQuery.isRefetchError;
  const olderFailed = threadQuery.isFetchNextPageError;

  function submitReply() {
    if (!draft.trim() || send.isPending) return;
    begin();
    setCompose((current) => ({ ...current, attempted: true }));
    send.mutate({ body: draft, key: compose.key });
  }

  function onDraftChange(value: string) {
    setDraft(value);
    // After an attempt, edited text is a new message and needs a new key;
    // an unedited retry keeps the key so it can never send twice.
    if (compose.attempted) setCompose(freshCompose());
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-head-sm font-medium text-gray-900 dark:text-white">
            {CHANNEL_LABELS[thread.channel] ?? thread.channel} ·{" "}
            <span className="break-all">{threadMemberLabel(thread)}</span>
          </p>
          <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
            {thread.channel === "in_app"
              ? "Signed-in app member"
              : thread.linked
                ? `Linked (${thread.linkedHow ?? "unknown"}) to ${thread.gogocashUserId ?? "—"}`
                : "Not linked — FAQ only, no wallet numbers"}
            {userHref ? (
              <>
                {" · "}
                <Link
                  href={userHref}
                  className="text-brand-500 dark:text-brand-400 font-medium hover:underline"
                >
                  Open user page
                </Link>
              </>
            ) : null}
          </p>
        </div>
        <Badge size="sm" color={status.color}>
          {status.label}
        </Badge>
      </div>

      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <ControlButton
            size="S"
            role="secondary"
            disabled={busy}
            onClick={() => {
              begin();
              markRead.mutate();
            }}
          >
            {markRead.isPending ? "Marking…" : "Mark read"}
          </ControlButton>
          <ControlButton
            size="S"
            role="secondary"
            disabled={busy || thread.status === "closed"}
            onClick={() => {
              begin();
              close.mutate();
            }}
          >
            {thread.status === "closed"
              ? "Closed"
              : close.isPending
                ? "Closing…"
                : "Close thread"}
          </ControlButton>
        </div>
      ) : null}

      {snapshot.linked ? (
        <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
          Country {snapshot.country ?? "—"} · Open missing orders{" "}
          {snapshot.openMissingOrders} · Last conversion{" "}
          {snapshot.lastConversion?.status || "none"}
        </p>
      ) : null}

      {replyWindow ? (
        <p
          className={
            replyWindow.open
              ? "text-head-sm-desc rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-gray-600 dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-400"
              : "text-head-sm-desc rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 font-medium text-amber-700 dark:border-gray-800 dark:bg-white/[0.02] dark:text-amber-600"
          }
        >
          {replyWindow.open
            ? `Messenger reply window open until ${formatDateTime(replyWindow.endsAt)}.`
            : "Messenger's 24-hour reply window has closed. Replies are refused until the customer writes again."}
        </p>
      ) : null}

      {blockedUntil ? (
        <p className="text-head-sm-desc font-medium text-amber-700 dark:text-amber-600">
          Member messages are paused until {formatDateTime(blockedUntil)}.
        </p>
      ) : null}

      {canLinkThread(thread, canManage) ? (
        <div className="flex gap-2">
          <ControlInput
            size="S"
            aria-label="GoGoCash user id to link"
            placeholder="GoGoCash user id"
            value={linkUserId}
            onChange={(event) => setLinkUserId(event.target.value)}
          />
          <ControlButton
            size="S"
            role="secondary"
            disabled={busy || !linkUserId.trim()}
            onClick={() => {
              begin();
              link.mutate(linkUserId.trim());
            }}
          >
            Link
          </ControlButton>
        </div>
      ) : null}

      {pollFailed ? (
        <p className="text-head-sm-desc text-amber-700 dark:text-amber-600">
          Live updates paused: the last refresh failed. Showing what was loaded
          earlier; it retries automatically.
        </p>
      ) : null}

      <div className="max-h-96 overflow-y-auto" aria-live="polite">
        {threadQuery.hasNextPage ? (
          <div className="mb-2 flex justify-center">
            <ControlButton
              size="S"
              role="ghost"
              disabled={threadQuery.isFetchingNextPage}
              onClick={() => void threadQuery.fetchNextPage()}
            >
              {threadQuery.isFetchingNextPage
                ? "Loading…"
                : "Load earlier messages"}
            </ControlButton>
          </div>
        ) : null}
        {olderFailed ? (
          <p
            role="alert"
            className="text-head-sm-desc mb-2 text-center text-red-600 dark:text-red-300"
          >
            Couldn&apos;t load earlier messages.{" "}
            {describeInboxError(threadQuery.error, "thread").detail}
          </p>
        ) : null}
        {messages.length === 0 ? (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            No messages in this thread yet.
          </p>
        ) : (
          <ul className="space-y-2" aria-label="Messages">
            {messages.map((message) => (
              <CustomerInboxMessageItem
                key={message.id}
                message={message}
                channel={thread.channel}
                userHref={userHref}
              />
            ))}
          </ul>
        )}
      </div>

      {notice ? (
        <p
          role="status"
          className={
            notice.tone === "success"
              ? "text-head-sm text-success-600"
              : "text-head-sm text-gray-600 dark:text-gray-400"
          }
        >
          {notice.text}
        </p>
      ) : null}
      {actionError ? (
        <div role="alert">
          <p className="text-head-sm font-medium text-red-600 dark:text-red-300">
            {actionError.title}
          </p>
          <p className="text-head-sm-desc text-red-600 dark:text-red-300">
            {actionError.detail}
          </p>
        </div>
      ) : null}

      <AiDraftPanel
        threadId={threadId}
        canManage={canManage}
        latestCustomerMessageId={latestCustomerMessageId(messages)}
        onUse={(text) => {
          begin();
          onDraftChange(text.slice(0, SUPPORT_STAFF_TEXT_MAX));
          document.getElementById(composerId)?.focus();
        }}
      />

      {canManage ? (
        <div className="flex flex-col gap-2">
          <label
            htmlFor={composerId}
            className="text-head-sm font-medium text-gray-900 dark:text-white"
          >
            Reply
          </label>
          <textarea
            id={composerId}
            className="text-head-sm focus-visible:ring-brand-500/40 w-full rounded-lg border border-gray-300 bg-white p-2 text-gray-900 placeholder:text-gray-400 focus-visible:ring-2 focus-visible:outline-none disabled:opacity-60 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            rows={4}
            maxLength={SUPPORT_STAFF_TEXT_MAX}
            value={draft}
            disabled={send.isPending}
            onChange={(event) => onDraftChange(event.target.value)}
            placeholder={
              thread.channel === "in_app"
                ? "Reply in the app. The member sees it as GoGoCash Support."
                : `Reply on ${CHANNEL_LABELS[thread.channel] ?? thread.channel}.`
            }
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-head-sm-desc text-gray-600 dark:text-gray-400">
              {draft.length} / {SUPPORT_STAFF_TEXT_MAX}
            </span>
            <ControlButton
              size="S"
              role="primary"
              disabled={
                !draft.trim() || send.isPending || replyWindow?.open === false
              }
              onClick={submitReply}
            >
              {send.isPending ? "Sending…" : "Send"}
            </ControlButton>
          </div>
        </div>
      ) : (
        <p className="text-head-sm text-gray-600 dark:text-gray-400">
          Read-only. You can view this thread but not reply.
        </p>
      )}
    </div>
  );
}
