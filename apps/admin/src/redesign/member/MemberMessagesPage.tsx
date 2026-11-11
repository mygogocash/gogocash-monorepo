"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { getMemberMessages } from "@/lib/api/memberMessagesApi";

import { FrameIcon } from "../frame/frameIcons";
import { formatDateTimeLine } from "../format";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import DateTimeCell from "../ui/DateTimeCell";
import ErrorLine from "../ui/ErrorLine";
import FormField from "../ui/FormField";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";
import PageContainer from "../ui/PageContainer";
import StatusPill from "../ui/StatusPill";

import { DrillBlock, DrillHeader } from "./MemberDrill";
import type { MemberLinks } from "./memberLinks";
import {
  CHANNEL_OPTIONS,
  messageLines,
  messagesQuery,
  type MessageLine,
} from "./memberMessages";
import type { MemberChip } from "./memberModel";

const NOTE =
  "Every email, push, LINE message and in-app notice GoGoCash sent this member. Only Super Admins see this page, and each look is logged. Addresses and phone numbers are never shown.";

const COLUMNS: readonly DataTableColumn<MessageLine>[] = [
  {
    key: "when",
    header: "When",
    width: "140px",
    cell: (row) => <DateTimeCell value={row.at} />,
  },
  {
    key: "message",
    header: "Message",
    width: "minmax(0, 1.4fr)",
    cell: (row) => (
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        <span className="text-ggc-body text-ggc-ink [overflow-wrap:anywhere]">
          {row.title}
        </span>
        {row.eventKey ? (
          <span className="font-ggc-mono text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
            {row.eventKey}
          </span>
        ) : null}
      </span>
    ),
  },
  {
    key: "channel",
    header: "Channel",
    width: "100px",
    cell: (row) => <TextCell>{row.channel}</TextCell>,
  },
  {
    key: "status",
    header: "Status",
    width: "minmax(0, 1.3fr)",
    cell: (row) => (
      <StatusPill
        label={row.status.label}
        tone={row.status.tone}
        sub={row.status.sub ?? undefined}
        slim
      />
    ),
  },
  {
    key: "provider",
    header: "Provider ID",
    width: "120px",
    cell: (row) =>
      row.providerId ? (
        <span className="font-ggc-mono text-ggc-id-body text-ggc-ink [overflow-wrap:anywhere]">
          {row.providerId}
        </span>
      ) : (
        <span className="text-ggc-body text-ggc-ink-faint">None</span>
      ),
  },
];

const Note = ({ children }: { children: string }) => (
  <p className="text-ggc-body text-ggc-ink-muted m-0">{children}</p>
);

/** The member board's empty list (MemberC, isEmpty): a dashed box, icon and words. */
function EmptyLog() {
  return (
    <div className="border-ggc-line-strong rounded-ggc-xl flex flex-col items-center gap-2 border border-dashed px-6 py-10 text-center">
      <FrameIcon
        name="bell"
        size={28}
        strokeWidth={1.75}
        className="text-ggc-ink-faint"
      />
      <span className="text-ggc-body text-ggc-ink font-bold">
        No messages yet
      </span>
      <span className="text-ggc-body text-ggc-ink-muted max-w-[420px]">
        Emails, pushes, LINE messages and in-app notices show here once GoGoCash
        sends this member one.
      </span>
    </div>
  );
}

/**
 * #5723 email slice 2.4, the member's Messages tab: what GoGoCash sent this
 * member, from the member delivery ledger, newest first and paged by the API
 * (`GET /admin/members/:userId/messages`). Super Admin only: the member page
 * offers it to nobody else, and the API refuses everyone else.
 */
export default function MemberMessagesPage({
  userId,
  heading,
  chip,
  links,
}: {
  userId: string;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
}) {
  const [channel, setChannel] = useState("");
  // A page number belongs to the channel it was picked under: a new channel
  // starts again at page 1 (reset during render, guarded so it settles).
  const [paging, setPaging] = useState({ channel, page: 1 });
  if (paging.channel !== channel) setPaging({ channel, page: 1 });
  // The kit's sizes (10, 25, 50), all within the read's limit of 100.
  const [size, setSize] = useState<number>(DEFAULT_PAGE_SIZE);
  const query = messagesQuery({ channel, page: paging.page, limit: size });
  // Every answered read writes one access-log row on the API, so the page
  // reads once per visit and per page, as the sign-ins page does: never from
  // a cache, never again behind the admin's back, never retried.
  const messagesQ = useQuery({
    queryKey: ["admin", "member-messages", userId, query],
    queryFn: () => getMemberMessages(userId, query),
    gcTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  // Counted only from an answer to this read, never beside a refusal.
  const total = messagesQ.isSuccess ? messagesQ.data.meta.total : 0;

  let body;
  if (messagesQ.isPending || messagesQ.isError) {
    // One place for loading and failed, so the kit line stays mounted (#5710).
    body = (
      <>
        {messagesQ.isPending ? <Note>Loading…</Note> : null}
        <ErrorLine
          error={messagesQ.isError ? messagesQ.error : null}
          op="read"
          about="Could not load the messages."
          onRetry={() => void messagesQ.refetch()}
          onReload={() => void messagesQ.refetch()}
          listHref={links.hub}
        />
      </>
    );
  } else if (total === 0) {
    body = query.channel ? (
      <Note>No messages on this channel.</Note>
    ) : (
      <EmptyLog />
    );
  } else {
    body = (
      <DataTable
        title="Message log"
        columns={COLUMNS}
        rows={messageLines(messagesQ.data.data)}
        rowKey={(row) => row.id}
        minWidth={820}
        stacked={{
          // What, on which channel, and when: an email and its in-app row
          // for one event still read apart.
          title: (row) =>
            `${row.title} by ${row.channel}, ${formatDateTimeLine(row.at)}`,
          tieBreak: (row) => row.providerId ?? row.id,
          status: "status",
          facts: ["when", "channel", "provider"],
        }}
        pager={{
          page: paging.page,
          pageSize: size,
          total,
          onPageChange: (next) => setPaging({ channel, page: next }),
          onPageSizeChange: (next) => {
            setSize(next);
            setPaging({ channel, page: 1 });
          },
        }}
      />
    );
  }

  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Messages"
        chip={chip}
      />
      <div className="flex flex-col gap-6">
        <DrillBlock
          title="Message log"
          chip={
            total > 0
              ? `${total} ${total === 1 ? "message" : "messages"}, newest first`
              : undefined
          }
          desc={NOTE}
        >
          <div className="flex flex-wrap items-end gap-3">
            <FormField
              as="select"
              label="Channel"
              value={channel}
              options={CHANNEL_OPTIONS}
              onChange={(event) => setChannel(event.target.value)}
            />
          </div>
          {body}
        </DrillBlock>
      </div>
    </PageContainer>
  );
}
