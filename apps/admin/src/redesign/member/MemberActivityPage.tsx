"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { getMemberActivity } from "@/lib/api/memberActivityApi";

import {
  ACTIVITY_PERIODS,
  ACTIVITY_TYPES,
  activityQuery,
  type ActivityFilter,
} from "./memberActivity";
import { DrillHeader, LoadError } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import { activityTimeline, type MemberChip } from "./memberModel";
import MemberTimeline from "./MemberTimeline";
import { useDebounced } from "./useDebounced";
import StateBlock from "../ui/StateBlock";

const TYPE_OPTIONS = ACTIVITY_TYPES.map((group) => group.label);

const Note = ({ children }: { children: string }) => (
  <p className="text-ggc-body text-ggc-ink-muted m-0">{children}</p>
);

/**
 * Board 6A, "Activity" (MemberC, activity view): the member's timeline from
 * the activity read (#3477), filtered by kind, Bangkok dates and a search.
 */
export default function MemberActivityPage({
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
  const [filter, setFilter] = useState<ActivityFilter>({
    type: "",
    period: "Last 30 days",
    search: "",
  });
  const search = useDebounced(filter.search);
  const query = activityQuery({ ...filter, search }, new Date());
  const activityQ = useQuery({
    queryKey: ["admin", "member-activity", userId, query],
    queryFn: () => getMemberActivity(userId, query),
  });
  const set = (key: keyof ActivityFilter) => (value: string) =>
    setFilter((was) => ({ ...was, [key]: value }));

  const events = activityQ.data?.data ?? [];
  const total = activityQ.data?.meta.total ?? 0;
  let body;
  if (activityQ.isPending) {
    body = <Note>Loading…</Note>;
  } else if (activityQ.isError) {
    body = (
      <LoadError
        message="Could not load the activity."
        error={activityQ.error}
        onRetry={() => void activityQ.refetch()}
      />
    );
  } else if (events.length === 0) {
    body = (
      <StateBlock
        variant="empty"
        title="No activity matches these filters."
        onClearFilters={() =>
          setFilter({ type: "", period: "Last 30 days", search: "" })
        }
      />
    );
  } else {
    body = (
      <>
        <MemberTimeline items={activityTimeline(events)} size="page" />
        {total > events.length ? (
          <Note>{`Showing the newest ${events.length} of ${total}.`}</Note>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Activity"
        chip={chip}
      />
      <div className="flex max-w-[1040px] flex-col gap-2.5">
        <MemberFilters
          searchLabel="Search activity"
          placeholder="What happened…"
          search={filter.search}
          onSearch={set("search")}
          more={false}
          selects={[
            {
              label: "Type",
              all: "All activity",
              value: filter.type,
              options: TYPE_OPTIONS,
              onChange: set("type"),
            },
            {
              label: "Date",
              value: filter.period,
              options: ACTIVITY_PERIODS,
              onChange: set("period"),
            },
          ]}
        />
        {body}
      </div>
    </div>
  );
}
