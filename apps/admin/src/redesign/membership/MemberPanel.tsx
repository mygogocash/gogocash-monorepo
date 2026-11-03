"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ChangeEvent } from "react";

import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import type { UserMembership } from "@/types/adminModules";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import { billingHistoryLines } from "../member/memberBenefits";
import { memberBillingQuery } from "../member/memberQueries";
import Button, { ButtonLink } from "../ui/Button";
import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanel, { DetailPanelSection } from "../ui/DetailPanel";
import FormField from "../ui/FormField";
import KeyValueList from "../ui/KeyValueList";
import StateBlock from "../ui/StateBlock";
import StatusPill from "../ui/StatusPill";
import { cancelMembership, changeMemberTier } from "./membershipApi";
import {
  autoRenewWords,
  errorStatus,
  managedByProvider,
  memberName,
  memberPeriod,
  memberStatusPill,
  memberStatusWords,
  type TierRow,
} from "./membershipModel";

const NO_ANSWER = "The server did not answer. Try again in a moment.";
const CANCEL_CONSEQUENCE =
  "The membership is marked Cancelled now and does not renew. Your reason is saved with it.";
const CANCEL_NOTE =
  "Cancel marks the membership Cancelled now, so it does not renew.";
const PROVIDER_MANAGED =
  "The billing provider manages this membership, so it cannot be changed here.";
const ACTIVE_ONLY = "Only an active membership can be moved or cancelled.";

export type MemberChange =
  | { kind: "tier"; member: UserMembership; tier: TierRow }
  | { kind: "cancelled"; member: UserMembership };

type Props = {
  /** The member open in the panel; null keeps the panel closed. */
  member: UserMembership | null;
  tiers: readonly TierRow[];
  /** Super Admin only: the routes are `@Roles('superadmin')`. */
  canChange: boolean;
  onClose: () => void;
  /** A change the server accepted; the page says so and reads again. */
  onChanged: (change: MemberChange) => void;
};

/**
 * Board 1C, One member opened: the plan, the payments from the GoGoPass
 * billing record (#4069), and, for a Super Admin, Move to tier and Cancel
 * membership on an active membership. A membership the billing provider
 * manages is offered no change, since the API always refuses it; any
 * refusal shows the server's words.
 */
export default function MemberPanel({
  member,
  tiers,
  canChange,
  onClose,
  onChanged,
}: Props) {
  // A change can take away the control that made it (Cancel membership goes
  // once the member is cancelled), so the panel takes focus back after each
  // change: DetailPanel moves focus in when `recordId` changes.
  const [changes, setChanges] = useState(0);
  const name = member ? (memberName(member) ?? member.userId) : "";
  return (
    <DetailPanel
      open={member !== null}
      title={name}
      status={
        member ? <StatusPill {...memberStatusPill(member.status)} /> : null
      }
      density="roomy"
      recordId={member ? `${member.userId}#${changes}` : undefined}
      closeLabel="Close member"
      onClose={onClose}
      footer={
        member ? (
          <ButtonLink
            href={`/withdraw/${encodeURIComponent(member.userId)}`}
            variant="secondary"
          >
            Open member
          </ButtonLink>
        ) : null
      }
    >
      {member ? (
        <PanelBody
          key={member.userId}
          member={member}
          name={name}
          tiers={tiers}
          canChange={canChange}
          onChanged={(change) => {
            setChanges((n) => n + 1);
            onChanged(change);
          }}
        />
      ) : null}
    </DetailPanel>
  );
}

function PanelBody({
  member,
  name,
  tiers,
  canChange,
  onChanged,
}: {
  member: UserMembership;
  name: string;
  tiers: readonly TierRow[];
  canChange: boolean;
  onChanged: (change: MemberChange) => void;
}) {
  // Read once per member (the body is keyed by member), not on every render.
  const [now] = useState(() => Date.now());
  const period = memberPeriod(member, now);
  return (
    <>
      <KeyValueList
        labelWidth={128}
        parts={[
          {
            items: [
              {
                label: "Member ID",
                value: member.userId,
                mono: true,
                copy: { text: member.userId, label: "Copy user ID" },
              },
              { label: "Tier", value: member.tierName || EMPTY_VALUE },
              // Drawn as "GoGoPass Plus · monthly"; the server sends no
              // billing period yet.
              {
                label: "Billing period",
                value: (
                  <StateBlock variant="waiting">
                    <span>{EMPTY_VALUE}</span>
                  </StateBlock>
                ),
              },
              { label: "Started", value: formatDateTimeLine(member.startDate) },
              {
                label: period?.label ?? "Renews",
                value: period
                  ? `${period.date} · ${autoRenewWords(member.autoRenew).toLowerCase()}`
                  : EMPTY_VALUE,
              },
              { label: "Status", value: memberStatusWords(member.status) },
            ],
          },
        ]}
      />
      <Payments userId={member.userId} />
      {!canChange ? null : managedByProvider(member) ||
        member.status !== "active" ? (
        <DetailPanelSection title="Change for this member">
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            {managedByProvider(member) ? PROVIDER_MANAGED : ACTIVE_ONLY}
          </p>
        </DetailPanelSection>
      ) : (
        <Changes
          member={member}
          name={name}
          tiers={tiers}
          onChanged={onChanged}
        />
      )}
    </>
  );
}

function Payments({ userId }: { userId: string }) {
  const billingQ = useQuery(memberBillingQuery(userId));
  let body;
  if (billingQ.isPending) {
    body = (
      <StateBlock
        variant="loading"
        shape="lines"
        count={2}
        label="Loading payments"
      />
    );
  } else if (billingQ.isError) {
    body =
      errorStatus(billingQ.error) === 404 ? (
        <StateBlock variant="waiting">
          <p className="text-ggc-body text-ggc-ink-muted m-0">{EMPTY_VALUE}</p>
        </StateBlock>
      ) : (
        <StateBlock
          variant="error"
          what="payments"
          reason={getApiErrorMessage(billingQ.error, NO_ANSWER)}
          onRetry={() => void billingQ.refetch()}
        />
      );
  } else {
    const lines = billingHistoryLines(billingQ.data.rows, {
      userId,
      anonymized: false,
    });
    body =
      lines.length === 0 ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">
          {billingQ.data.recording ? "No payments yet." : "Not recorded yet"}
        </p>
      ) : (
        <KeyValueList
          parts={lines.map((line) => ({
            items: [
              { label: line.date, value: `${line.amount} · ${line.status}` },
            ],
          }))}
        />
      );
  }
  return <DetailPanelSection title="Payments">{body}</DetailPanelSection>;
}

function Changes({
  member,
  name,
  tiers,
  onChanged,
}: {
  member: UserMembership;
  name: string;
  tiers: readonly TierRow[];
  onChanged: (change: MemberChange) => void;
}) {
  const [moveTo, setMoveTo] = useState("");
  const [changeError, setChangeError] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const others = tiers.filter((tier) => tier.id !== member.tierId);
  const target = others.find((tier) => tier.id === moveTo) ?? null;

  const change = useMutation({
    mutationFn: (tier: TierRow) => changeMemberTier(member.userId, tier.id),
    onSuccess: (_data, tier) => {
      setMoveTo("");
      onChanged({ kind: "tier", member, tier });
    },
    onError: (error) => setChangeError(getApiErrorMessage(error, NO_ANSWER)),
  });

  const cancel = useMutation({
    mutationFn: (reason: string) => cancelMembership(member.userId, reason),
    onSuccess: () => {
      setCancelOpen(false);
      onChanged({ kind: "cancelled", member });
    },
    onError: (error) => setCancelError(getApiErrorMessage(error, NO_ANSWER)),
  });

  return (
    <DetailPanelSection title="Change for this member">
      <div className="flex flex-col gap-3">
        <FormField
          as="select"
          label="Move to tier"
          options={[
            { value: "", label: "Pick a tier" },
            // The API moves a member onto an Off tier too: say it is Off.
            ...others.map((tier) => ({
              value: tier.id,
              label: tier.isOn ? tier.name : `${tier.name} (Off)`,
            })),
          ]}
          value={moveTo}
          disabled={change.isPending}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            setChangeError(null);
            setMoveTo(event.target.value);
          }}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={!target || change.isPending}
            onClick={() => {
              if (!target) return;
              setChangeError(null);
              change.mutate(target);
            }}
          >
            Change tier
          </Button>
          <Button
            variant="dangerOutline"
            disabled={change.isPending}
            onClick={() => {
              setCancelError(null);
              setCancelOpen(true);
            }}
          >
            Cancel membership
          </Button>
        </div>
        <p className="text-ggc-caption text-ggc-ink-muted m-0">{CANCEL_NOTE}</p>
        {changeError ? (
          <p role="alert" className="text-ggc-body text-ggc-danger-strong m-0">
            {changeError}
          </p>
        ) : null}
      </div>
      <ConfirmDialog
        open={cancelOpen}
        title={`Cancel ${name}'s membership?`}
        consequence={CANCEL_CONSEQUENCE}
        confirmLabel="Cancel membership"
        tone="danger"
        reason={{ required: true }}
        busy={cancel.isPending}
        error={cancelError}
        onConfirm={(reason) => {
          setCancelError(null);
          cancel.mutate(reason);
        }}
        onCancel={() => setCancelOpen(false)}
      />
    </DetailPanelSection>
  );
}
