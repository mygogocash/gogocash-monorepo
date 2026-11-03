"use client";

import type { AdminV2GoGoPassMember } from "@gogocash/contracts";
import { useQuery } from "@tanstack/react-query";

import { getGoGoPassMember } from "@/lib/api/adminV2MembersQuestApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { formatDateTimeLine, formatMoney } from "../format";
import DetailPanel from "../ui/DetailPanel";
import IdCopy from "../ui/IdCopy";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import {
  GOGOPASS_QUERY_ROOT,
  gogopassMemberName,
  gogopassRenewsWords,
  gogopassStatusPill,
  gogopassStoreWords,
} from "./gogopassModel";

type Props = {
  /** The row whose View was pressed; null keeps the panel closed. */
  member: AdminV2GoGoPassMember | null;
  onClose: () => void;
};

/**
 * Board 1B: one member opened, in the 440px roomy panel. Read only. The
 * member read (one personal-data read on the server) fires only once View
 * is pressed: the panel's body mounts with the panel, never before.
 */
export default function GoGoPassMemberPanel({ member, onClose }: Props) {
  const name = member ? gogopassMemberName(member) : null;
  return (
    <DetailPanel
      open={member !== null}
      title={name ?? "GoGoPass member"}
      density="roomy"
      onClose={onClose}
      closeLabel="Close member"
      recordId={member?.userId}
      meta={
        member ? (
          <IdCopy
            id={member.userId}
            // D3: the kit cell's words, "Copy user ID" with no username.
            copyLabel={name ? `Copy user ID of ${name}` : "Copy user ID"}
          />
        ) : null
      }
    >
      {member ? <MemberFacts userId={member.userId} /> : null}
    </DetailPanel>
  );
}

function MemberFacts({ userId }: { userId: string }) {
  const memberQ = useQuery({
    queryKey: [...GOGOPASS_QUERY_ROOT, "member", userId],
    queryFn: () => getGoGoPassMember(userId),
  });

  if (memberQ.isPending) {
    return (
      <StateBlock
        variant="loading"
        shape="lines"
        count={7}
        label="Loading the member"
      />
    );
  }
  if (memberQ.isError) {
    return (
      <StateBlock
        variant="error"
        what="this member"
        reason={getApiErrorMessage(memberQ.error, "the server did not answer.")}
        onRetry={() => void memberQ.refetch()}
      />
    );
  }

  const data = memberQ.data;
  return (
    <>
      <KeyValueList
        labelWidth={170}
        parts={[
          {
            items: [
              { label: "Joined", value: formatDateTimeLine(data.joinedAt) },
              { label: "Bought in", value: gogopassStoreWords(data.store) },
              {
                label: "Renews",
                value: gogopassRenewsWords(data),
                tone: data.renewalsRecorded ? undefined : "muted",
              },
              {
                label: "Status",
                value: <StatusPill {...gogopassStatusPill(data.status)} />,
              },
            ],
          },
          {
            title: "This month",
            items: [
              {
                label: "Free withdrawals used",
                value: String(data.freeWithdrawalsUsed),
              },
              {
                label: "Fees waived",
                value: formatMoney(
                  data.feesWaived.amount,
                  data.feesWaived.currency,
                ),
              },
            ],
          },
          {
            items: [
              {
                label: "Extra Quest points",
                value: String(data.extraQuestPoints),
              },
            ],
          },
        ]}
      />
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Nothing is charged here. Members buy and cancel in the app store.
      </p>
    </>
  );
}
