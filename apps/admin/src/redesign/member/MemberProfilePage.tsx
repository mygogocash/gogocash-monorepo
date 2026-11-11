"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { shouldShowMockOtpHint } from "@/lib/mockOtpHint";

import Button, { ButtonLink } from "../ui/Button";
import DataTable, { TextCell, type DataTableColumn } from "../ui/DataTable";
import { CopyButton } from "../ui/IdCopy";

import { DrillBlock, DrillHeader } from "./MemberDrill";
import { MemberPillView } from "./MemberHub";
import MemberLinkForm from "./MemberLinkForm";
import type { MemberLinks } from "./memberLinks";
import type {
  BalanceLine,
  ContactLine,
  MemberPill,
  MemberProfileModel,
  ProfileField,
} from "./memberModel";
import PageContainer from "../ui/PageContainer";

const BALANCE_COLUMNS: readonly DataTableColumn<BalanceLine>[] = [
  {
    key: "amount",
    header: "Amount",
    width: "minmax(0, 1fr)",
    type: "money",
    cell: (row) => <TextCell strong>{row.amount}</TextCell>,
  },
  {
    key: "currency",
    header: "Currency",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.currency}</TextCell>,
  },
  {
    key: "country",
    header: "Country",
    width: "minmax(0, 1fr)",
    cell: (row) => <TextCell>{row.country}</TextCell>,
  },
  {
    key: "updated",
    header: "Last updated",
    width: "160px",
    cell: (row) => <TextCell sub={row.time || undefined}>{row.date}</TextCell>,
  },
];

const CARD =
  "border-ggc-line rounded-ggc-xl bg-ggc-surface flex min-w-0 flex-col border";

function fieldText(field: ProfileField): string {
  return field.mono
    ? "font-ggc-mono text-ggc-id-body text-ggc-ink"
    : `text-ggc-body ${field.faint ? "text-ggc-ink-faint" : "text-ggc-ink"}`;
}

/** The value, then its pill; an empty value with a pill is the pill alone. */
function FieldValue({
  field,
  lines,
}: {
  field: ProfileField;
  lines?: boolean;
}) {
  return (
    <>
      {field.value ? (
        <span
          className={`[overflow-wrap:anywhere] ${lines ? "whitespace-pre-line" : ""} ${fieldText(field)}`}
        >
          {field.value}
        </span>
      ) : null}
      {field.pill ? <MemberPillView pill={field.pill} /> : null}
    </>
  );
}

/** The board's two cards side by side: the IDs, then the contacts. */
function Pair({ children }: { children: ReactNode }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(320px,100%),1fr))] items-start gap-4">
      {children}
    </div>
  );
}

function PairCard({
  title,
  pill,
  children,
}: {
  title: string;
  pill?: MemberPill | null;
  children: ReactNode;
}) {
  return (
    <div data-pair-card className={`${CARD} gap-3 p-4`}>
      <div className="flex items-start gap-2">
        <span className="text-ggc-body text-ggc-ink min-w-0 flex-auto font-bold">
          {title}
        </span>
        {pill ? <MemberPillView pill={pill} slim={false} /> : null}
      </div>
      {children}
    </div>
  );
}

function BigValue({
  value,
  copyLabel,
}: {
  value: string | null;
  copyLabel: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <span className="font-ggc-mono text-ggc-id-body text-ggc-ink min-w-0 flex-auto [overflow-wrap:anywhere]">
        {value || "—"}
      </span>
      {value ? <CopyButton value={value} label={copyLabel} size={28} /> : null}
    </div>
  );
}

function NumberedList({
  lines,
  copyName,
}: {
  lines: readonly ContactLine[];
  copyName: string;
}) {
  if (lines.length === 0) {
    return <p className="text-ggc-body text-ggc-ink-muted m-0">—</p>;
  }
  return (
    <ol className="m-0 flex list-none flex-col gap-1.5 p-0">
      {lines.map((line, index) => (
        <li key={line.copy} className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="bg-ggc-subtle text-ggc-caption text-ggc-ink-muted flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-bold"
          >
            {index + 1}
          </span>
          <span className="text-ggc-body text-ggc-ink min-w-0 flex-auto [overflow-wrap:anywhere]">
            {line.display}
          </span>
          <CopyButton
            value={line.copy}
            label={`Copy ${copyName} ${index + 1}`}
            size={28}
          />
        </li>
      ))}
    </ol>
  );
}

function Legacy({
  label,
  value,
  copy,
  copyLabel,
  linked,
}: {
  label: string;
  value: string;
  copy: string;
  copyLabel: string;
  linked: boolean;
}) {
  return (
    <div className="border-ggc-line flex flex-col gap-1.5 border-t pt-3">
      <span className="text-ggc-caption text-ggc-ink-muted flex flex-wrap items-center gap-1.5">
        {label}
        {linked ? (
          <span className="rounded-ggc-pill bg-ggc-accent-soft text-ggc-accent-strong px-[7px] py-px font-medium">
            Linked
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="text-ggc-body text-ggc-ink min-w-0 flex-auto [overflow-wrap:anywhere]">
          {value}
        </span>
        <CopyButton value={copy} label={copyLabel} size={28} />
      </span>
    </div>
  );
}

/**
 * The general information cards in even rows: one, then two to a row from
 * 692px of room, then all of them in one row once each gets 340px. Auto-fit
 * columns would wrap four cards 3 + 1 at about 1440px on the wide page
 * (#5707 review round 1). Three cards sit 2 + 1 until the three fit.
 */
function infoGrid(count: number): string {
  const base = "grid grid-cols-1 items-stretch gap-3 @min-[692px]:grid-cols-2";
  if (count === 3) return `${base} @min-[1044px]:grid-cols-3`;
  if (count >= 4) return `${base} @min-[1396px]:grid-cols-4`;
  return base;
}

/**
 * General information: cards of 120px labels, a 28px copy column (44px below
 * 768px, the copy button's phone size, #5707).
 */
function InfoCards({ cards }: { cards: MemberProfileModel["cards"] }) {
  return (
    <div className="@container">
      <div className={infoGrid(cards.length)}>
        {cards.map((card) => (
          <div
            key={card.title}
            data-info-card
            className={`${CARD} gap-0.5 px-4 py-3.5`}
          >
            <span className="text-ggc-body text-ggc-ink pb-1.5 font-bold">
              {card.title}
            </span>
            {card.fields.map((field) => (
              <div
                key={field.label}
                className="grid min-h-[30px] grid-cols-[120px_minmax(0,1fr)_28px] items-start gap-3 max-md:grid-cols-[120px_minmax(0,1fr)_44px]"
              >
                <span className="text-ggc-body text-ggc-ink-muted pt-1">
                  {field.label}
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1.5 pt-1">
                  <FieldValue field={field} lines />
                </span>
                {field.copy ? (
                  <CopyButton
                    value={field.copy.text}
                    label={field.copy.label}
                    size={28}
                  />
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** The legacy record in three columns of 170px labels, read only. */
function Lines({
  parts,
}: {
  parts: readonly { title?: string; fields: readonly ProfileField[] }[];
}) {
  return (
    <div className={`${CARD} px-4 py-1`}>
      {parts.map((part, index) => (
        <div
          key={part.title ?? "main"}
          className={`flex flex-col gap-1.5 py-3 ${index ? "border-ggc-line border-t" : ""}`}
        >
          {part.title ? (
            <span className="text-ggc-body text-ggc-ink font-bold">
              {part.title}
            </span>
          ) : null}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-x-8 gap-y-0.5">
            {part.fields.map((field) => (
              <div
                key={field.label}
                // The label stacks over the value below 400px, as
                // KeyValueList does (#5707).
                className="grid min-h-8 grid-cols-1 items-center gap-2 min-[400px]:grid-cols-[170px_minmax(0,1fr)_28px]"
              >
                <span className="text-ggc-body text-ggc-ink-muted">
                  {field.label}
                </span>
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <FieldValue field={field} />
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function MyCashbackBlocks({
  block,
}: {
  block: MemberProfileModel["myCashback"];
}) {
  if (block.state === "empty") return null;
  if (block.state !== "ready") {
    return (
      <DrillBlock
        title="MyCashback profile"
        desc="From the legacy MyCashback account. Read only."
      >
        {block.state === "loading" ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
        ) : (
          <p className="text-ggc-body text-ggc-danger m-0">
            The MyCashback profile could not be loaded for this user ID.
          </p>
        )}
      </DrillBlock>
    );
  }
  const rows = block.balances.length;
  return (
    <>
      <DrillBlock
        title="MyCashback profile"
        desc="From the legacy MyCashback account. Read only."
      >
        <Lines
          parts={[
            { fields: block.fields },
            { title: "Bonuses & metadata", fields: block.bonuses },
          ]}
        />
      </DrillBlock>
      <DrillBlock
        title="MyCashback balances"
        chip={`${rows} ${rows === 1 ? "row" : "rows"}`}
      >
        {rows === 0 ? (
          <p className="text-ggc-body text-ggc-ink-muted m-0">
            No balance rows
          </p>
        ) : (
          <DataTable
            title="MyCashback balances"
            columns={BALANCE_COLUMNS}
            rows={block.balances}
            rowKey={(row) => row.id}
            minWidth={560}
            stacked={{
              title: (row) => `Balance ${row.currency} ${row.country}`,
              facts: ["amount", "currency", "country", "updated"],
            }}
          />
        )}
      </DrillBlock>
    </>
  );
}

/** Board 2A, "Profile details" (MemberC, profile view). */
export default function MemberProfilePage({
  model,
  links,
}: {
  model: MemberProfileModel;
  links: MemberLinks;
}) {
  const queryClient = useQueryClient();
  return (
    <PageContainer width="wide" gap="tight">
      <DrillHeader
        backHref={links.hub}
        backLabel={model.heading}
        title="Profile details"
        chip={model.chip}
        action={
          model.deleted ? (
            <Button variant="secondary" size="header" disabled>
              Edit details
            </Button>
          ) : (
            <ButtonLink href={links.edit} variant="secondary" size="header">
              Edit details
            </ButtonLink>
          )
        }
      />
      <div className="flex flex-col gap-6">
        <DrillBlock>
          <Pair>
            <PairCard title="User ID">
              <BigValue value={model.userId} copyLabel="Copy user ID" />
            </PairCard>
            <PairCard title="Wallet">
              <BigValue value={model.wallet} copyLabel="Copy wallet address" />
            </PairCard>
          </Pair>
        </DrillBlock>
        <DrillBlock>
          <Pair>
            <PairCard title="Email addresses" pill={model.emailPill}>
              <NumberedList lines={model.emails} copyName="email" />
              {model.legacyEmail ? (
                <Legacy
                  label="MyCashback email (legacy record)"
                  value={model.legacyEmail.value}
                  copy={model.legacyEmail.value}
                  copyLabel="Copy MyCashback email"
                  linked={model.legacyEmail.linked}
                />
              ) : null}
            </PairCard>
            <PairCard title="Phone numbers" pill={model.phonePill}>
              <NumberedList lines={model.phones} copyName="phone" />
              {model.legacyPhone ? (
                <Legacy
                  label="MyCashback phone (legacy record)"
                  value={model.legacyPhone.display}
                  copy={model.legacyPhone.copy}
                  copyLabel="Copy MyCashback phone"
                  linked
                />
              ) : null}
            </PairCard>
          </Pair>
        </DrillBlock>
        <DrillBlock title="General information">
          <InfoCards cards={model.cards} />
        </DrillBlock>
        <MemberLinkForm
          userId={model.userId}
          linked={model.linkedMyCashback}
          showMockOtpHint={shouldShowMockOtpHint()}
          listHref={links.hub}
          onLinked={() => {
            void queryClient.invalidateQueries({
              queryKey: ["getWithdrawDetail"],
            });
            void queryClient.invalidateQueries({
              queryKey: ["mycashbackUserProfile"],
            });
          }}
        />
        <MyCashbackBlocks block={model.myCashback} />
      </div>
    </PageContainer>
  );
}
