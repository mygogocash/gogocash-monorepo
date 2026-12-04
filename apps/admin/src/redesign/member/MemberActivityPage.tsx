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
import ErrorLine from "../ui/ErrorLine";
import StateBlock from "../ui/StateBlock";
import { DrillHeader } from "./MemberDrill";
import MemberFilters from "./MemberFilters";
import type { MemberLinks } from "./memberLinks";
import { activityTimeline, type MemberChip } from "./memberModel";
import MemberTimeline from "./MemberTimeline";
import { useDebouncedState } from "./useDebounced";
import PageContainer from "../ui/PageContainer";

const TYPE_OPTIONS = ACTIVITY_TYPES.map((group) => group.label);

/** The filter the page opens with: every kind, the last 30 days, no search. */
const START_FILTER: ActivityFilter = {
  type: "",
  period: "Last 30 days",
  search: "",
};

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
  const [filter, setFilter] = useState<ActivityFilter>(START_FILTER);
  const [search, settleSearch] = useDebouncedState(filter.search);
  // eslint-disable-next-line react-hooks/purity -- the period filter is counted back from today
  const query = activityQuery({ ...filter, search }, new Date());
  const activityQ = useQuery({
    queryKey: ["admin", "member-activity", userId, query],
    queryFn: () => getMemberActivity(userId, query),
  });
  const set = (key: keyof ActivityFilter) => (value: string) =>
    setFilter((was) => ({ ...was, [key]: value }));

  // Clear filters is offered only when it changes something (#5812 review M4).
  const filtered =
    filter.type !== START_FILTER.type ||
    filter.period !== START_FILTER.period ||
    filter.search !== START_FILTER.search;

  const events = activityQ.data?.data ?? [];
  const total = activityQ.data?.meta.total ?? 0;
  let body;
  if (activityQ.isPending || activityQ.isError) {
    // One place for loading and failed, so the kit line stays mounted and a
    // wait's status region is already on the page (#5710).
    body = (
      <>
        {activityQ.isPending ? (
          <StateBlock
            variant="loading"
            shape="rows"
            count={5}
            label="Loading activity"
          />
        ) : null}
        <ErrorLine
          error={activityQ.isError ? activityQ.error : null}
          op="read"
          about="Could not load the activity."
          onRetry={() => void activityQ.refetch()}
          onReload={() => void activityQ.refetch()}
          listHref={links.hub}
        />
      </>
    );
  } else if (events.length === 0) {
    body = filtered ? (
      <StateBlock
        variant="empty"
        title="No activity matches these filters."
        onClearFilters={() => {
          setFilter(START_FILTER);
          // No read goes out with the old search a typing pause later.
          settleSearch(START_FILTER.search);
        }}
      />
    ) : (
      <StateBlock
        variant="empty"
        title="No activity in the last 30 days."
        text="Pick a longer period under Date to see older activity."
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
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Activity"
        chip={chip}
      />
      <div className="flex flex-col gap-2.5">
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
    </PageContainer>
  );
}
