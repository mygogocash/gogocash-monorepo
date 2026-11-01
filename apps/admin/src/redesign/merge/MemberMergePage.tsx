"use client";

import {
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  type AdminV2MemberLookupHit,
  type AdminV2MemberMergeAccount,
  type AdminV2MemberMergePreviewResponse,
} from "@gogocash/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { previewMemberMerge } from "@/lib/api/adminV2MemberMergeApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { DrillBlock, DrillHeader } from "../member/MemberDrill";
import { memberLinks, type MemberLinks } from "../member/memberLinks";
import type { MemberChip } from "../member/memberModel";
import { IconButton } from "../ui/Button";
import MemberCell from "../ui/MemberCell";
import MemberLookupField from "../ui/MemberLookupField";
import SideBySideCompare, { type CompareRow } from "../ui/SideBySideCompare";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";

import {
  isSameMember,
  memberMergeEndpointsReady,
  mergeAfter,
  mergeBlockView,
  mergeCompareRows,
  mergeFactLabels,
  mergePair,
  type MergeBlockView,
  type MergeSide,
} from "./memberMergeModel";

// The red box the redesign draws for a refusal in the server's words.
const RED_BOX =
  "text-ggc-body text-ggc-danger border-ggc-danger bg-ggc-danger-soft rounded-ggc-lg m-0 border px-3.5 py-2.5";
const LINK =
  "text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus inline-flex items-center gap-1.5 self-start font-bold focus-visible:outline-2 focus-visible:outline-offset-2";
const COMPARE_LABEL = "Compare the two accounts";
const SHEET_TITLE = "Pick the account to keep";
/** Every preview this page reads lives under this key, one entry per pair. */
const PREVIEW_KEY = ["admin", "member-merge", "preview"] as const;

type Props = {
  /** The profile the admin started from. Kept by default. */
  userId: string;
  /** The list the profile was opened from, kept on links to another member. */
  from: string | null;
  heading: string;
  chip: MemberChip;
  links: MemberLinks;
};

/**
 * Merge two accounts (#4337): page 3 boards 10A to 10C, the read-only part.
 * Find the other account, compare the two side by side, pick the one to keep
 * and read what moves; a blocked pair shows why. Super Admins only (the route
 * sends everyone else to Access denied). The confirm and the merge write are
 * the next PR on this card, so nothing here sends a write.
 */
export default function MemberMergePage({
  userId,
  from,
  heading,
  chip,
  links,
}: Props) {
  const [text, setText] = useState("");
  const [found, setFound] = useState<AdminV2MemberLookupHit | null>(null);
  const queryClient = useQueryClient();
  // A preview is good for this visit only. The app's client keeps a read for
  // 30 minutes and never refetches on mount, so without this a return to the
  // page would show an unfreeze, a new freeze or new cashback late. Leaving
  // drops every preview; the next visit reads each pair again.
  useEffect(
    () => () => queryClient.removeQueries({ queryKey: PREVIEW_KEY }),
    [queryClient],
  );
  const same = found !== null && isSameMember(found.userId, userId);
  const other = same ? null : found;
  return (
    <div className="flex flex-col gap-5">
      <DrillHeader
        backHref={links.hub}
        backLabel={heading}
        title="Merge two accounts"
        chip={chip}
      />
      <DrillBlock title="Find the other account">
        <div className="flex max-w-[480px] flex-col gap-2">
          <MemberLookupField
            label="Other account"
            value={text}
            onValueChange={setText}
            onMemberChange={setFound}
            frozenNote="Accounts can't be merged while a wallet is frozen."
          />
          {same ? (
            <p role="alert" className={RED_BOX}>
              {ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE}
            </p>
          ) : null}
        </div>
      </DrillBlock>
      {other ? (
        memberMergeEndpointsReady() ? (
          <PreviewSheet
            key={other.userId}
            userId={userId}
            otherUserId={other.userId}
            from={from}
          />
        ) : (
          <WaitingSheet heading={heading} userId={userId} other={other} />
        )
      ) : null}
    </div>
  );
}

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}

/** A timeout or a rate limit clears on its own, so it offers Try again. */
function retryable(status: number | undefined): boolean {
  return (
    status === undefined || status >= 500 || status === 408 || status === 429
  );
}

/**
 * The compare sheet for one pair. Each preview is a logged personal-data read
 * (`member.merge_preview_viewed`), so it is read once per pair per visit: the
 * key holds both ids; a swap, a radio, focus, reconnect or finding the same
 * pair again reads nothing new; leaving the page drops it (MemberMergePage).
 * These options are set here, not left to the app's defaults.
 */
function PreviewSheet({
  userId,
  otherUserId,
  from,
}: {
  userId: string;
  otherUserId: string;
  from: string | null;
}) {
  const [keep, setKeep] = useState<MergeSide>("member");
  const query = useQuery({
    queryKey: [...PREVIEW_KEY, userId, otherUserId],
    queryFn: () => previewMemberMerge(userId, otherUserId),
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    // One read per press: Try again is the admin's call, never a silent retry.
    retry: false,
  });
  if (query.isPending || (query.isError && query.isFetching)) {
    return (
      <DrillBlock title={SHEET_TITLE}>
        <StateBlock
          variant="loading"
          shape="rows"
          count={6}
          label="Loading the two accounts"
        />
      </DrillBlock>
    );
  }
  if (query.isError) {
    const status = statusOf(query.error);
    const reason = getApiErrorMessage(query.error);
    return (
      <DrillBlock title={SHEET_TITLE}>
        {retryable(status) ? (
          <StateBlock
            variant="error"
            what="the two accounts"
            reason={reason}
            onRetry={() => void query.refetch()}
          />
        ) : (
          // A refusal (403, 404, 400) is the server's sentence as sent.
          <p role="alert" className={RED_BOX}>
            {reason}
          </p>
        )}
      </DrillBlock>
    );
  }
  const preview = query.data;
  const block = mergeBlockView(preview);
  const { kept, closed } = mergePair(preview, keep);
  return (
    <>
      <DrillBlock title={SHEET_TITLE}>
        <MergeCompare preview={preview} keep={keep} onKeep={setKeep} />
      </DrillBlock>
      {block ? (
        <BlockedBox block={block} from={from} />
      ) : (
        <AfterBox kept={kept} closed={closed} />
      )}
    </>
  );
}

function KeepRadio({
  group,
  name,
  checked,
  onPick,
  disabled = false,
}: {
  group: string;
  name: string;
  checked: boolean;
  onPick?: () => void;
  disabled?: boolean;
}) {
  return (
    <label className="text-ggc-body text-ggc-ink flex items-center gap-2 font-medium">
      <input
        type="radio"
        name={group}
        checked={checked}
        disabled={disabled}
        onChange={onPick}
        aria-label={`Keep this account: ${name}`}
        className="accent-ggc-accent m-0 size-4 shrink-0"
      />
      Keep this account
    </label>
  );
}

function frozenCell(account: AdminV2MemberMergeAccount, text: string) {
  return account.walletFrozen ? <StatusPill status="Freeze" /> : text;
}

/** Board 10A: both accounts side by side, a keep radio on each, Swap between. */
function MergeCompare({
  preview,
  keep,
  onKeep,
}: {
  preview: AdminV2MemberMergePreviewResponse;
  keep: MergeSide;
  onKeep: (side: MergeSide) => void;
}) {
  const group = useId();
  const rows: CompareRow[] = mergeCompareRows(preview).map((row) => ({
    label: row.label,
    left:
      row.fact === "walletFrozen"
        ? frozenCell(preview.member, row.left)
        : row.left,
    right:
      row.fact === "walletFrozen"
        ? frozenCell(preview.other, row.right)
        : row.right,
    same: row.same,
  }));
  return (
    <SideBySideCompare
      label={COMPARE_LABEL}
      left={{
        title: (
          <MemberCell name={preview.member.name} id={preview.member.userId} />
        ),
        action: (
          <KeepRadio
            group={group}
            name={preview.member.name}
            checked={keep === "member"}
            onPick={() => onKeep("member")}
          />
        ),
      }}
      right={{
        title: (
          <MemberCell name={preview.other.name} id={preview.other.userId} />
        ),
        action: (
          <KeepRadio
            group={group}
            name={preview.other.name}
            checked={keep === "other"}
            onPick={() => onKeep("other")}
          />
        ),
      }}
      between={
        <IconButton
          label="Swap which account to keep"
          icon="swap"
          size={36}
          bordered
          onClick={() => onKeep(keep === "member" ? "other" : "member")}
        />
      }
      rows={rows}
    />
  );
}

/**
 * Board 10A's green box: exactly what moves into the kept account, and that
 * the other account closes.
 */
function AfterBox({
  kept,
  closed,
}: {
  kept: AdminV2MemberMergeAccount;
  closed: AdminV2MemberMergeAccount;
}) {
  const headingId = useId();
  const after = mergeAfter(kept, closed);
  return (
    <section
      aria-labelledby={headingId}
      className="border-ggc-accent-tint-line bg-ggc-accent-tint rounded-ggc-xl flex flex-col gap-3 border px-5 py-4"
    >
      <h2
        id={headingId}
        className="text-ggc-card-title text-ggc-accent-strong m-0 font-bold"
      >
        After the merge
      </h2>
      <p className="text-ggc-body text-ggc-ink m-0">{after.intro}</p>
      <dl className="m-0 flex flex-col gap-1.5">
        {after.lines.map((line) => (
          <div
            key={line.label}
            className="text-ggc-body grid min-h-8 grid-cols-[200px_minmax(0,1fr)] items-center gap-3"
          >
            <dt className="text-ggc-ink-muted">{line.label}</dt>
            <dd className="text-ggc-ink m-0 [overflow-wrap:anywhere]">
              {line.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-ggc-body text-ggc-ink m-0 font-bold">{after.closes}</p>
    </section>
  );
}

/**
 * Board 10C: why Merge accounts stays off. A frozen wallet names who froze
 * it, when, and links to that member; every other block is the server's
 * sentence as sent, in the same red box.
 */
function BlockedBox({
  block,
  from,
}: {
  block: MergeBlockView;
  from: string | null;
}) {
  if (block.kind === "other") {
    return (
      <p role="alert" className={RED_BOX}>
        {block.message}
      </p>
    );
  }
  const { account } = block;
  return (
    <div role="alert" className={`${RED_BOX} flex flex-col gap-1.5`}>
      <p className="m-0 font-bold">{block.message}</p>
      <dl className="m-0 flex flex-col gap-0.5">
        <div className="flex flex-wrap gap-1.5">
          <dt>Frozen by</dt>
          <dd className="m-0">{account.walletFrozenBy ?? EMPTY_VALUE}</dd>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <dt>Frozen on</dt>
          <dd className="m-0">
            {account.walletFrozenAt
              ? formatDateTimeLine(account.walletFrozenAt)
              : EMPTY_VALUE}
          </dd>
        </div>
      </dl>
      <Link
        href={memberLinks(account.userId, from, false).hub}
        className={LINK}
      >
        {`Open ${account.name}`}
      </Link>
    </div>
  );
}

/**
 * A real API before #4336: the sheet is drawn greyed with no values, and no
 * preview is asked for (guideline section 6).
 */
function WaitingSheet({
  heading,
  userId,
  other,
}: {
  heading: string;
  userId: string;
  other: AdminV2MemberLookupHit;
}) {
  const group = useId();
  const otherName = other.name.displayName ?? other.userId;
  const rows: CompareRow[] = mergeFactLabels().map((label) => ({
    label,
    left: EMPTY_VALUE,
    right: EMPTY_VALUE,
  }));
  return (
    <DrillBlock title={SHEET_TITLE}>
      <StateBlock variant="waiting">
        <SideBySideCompare
          label={COMPARE_LABEL}
          left={{
            title: <MemberCell name={heading} id={userId} />,
            action: <KeepRadio group={group} name={heading} checked disabled />,
          }}
          right={{
            title: <MemberCell name={otherName} id={other.userId} />,
            action: (
              <KeepRadio
                group={group}
                name={otherName}
                checked={false}
                disabled
              />
            ),
          }}
          rows={rows}
        />
      </StateBlock>
    </DrillBlock>
  );
}
