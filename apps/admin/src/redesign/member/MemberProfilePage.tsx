"use client";

import { useQueryClient } from "@tanstack/react-query";

import AdminMyCashbackLinkCard from "@/components/withdraw/AdminMyCashbackLinkCard";
import { shouldShowMockOtpHint } from "@/lib/mockOtpHint";

import { ButtonLink } from "../ui/Button";
import Button from "../ui/Button";
import DataTable, { type DataTableColumn } from "../ui/DataTable";
import { CopyButton } from "../ui/IdCopy";

import { BackLink, MemberPillView } from "./MemberHub";
import type { MemberLinks } from "./memberLinks";
import type {
  BalanceLine,
  MemberProfileModel,
  ProfileField,
} from "./memberModel";

const BALANCE_COLUMNS: readonly DataTableColumn<BalanceLine>[] = [
  {
    key: "amount",
    header: "Amount",
    width: "160px",
    cell: (row) => <span className="tabular-nums">{row.amount}</span>,
  },
  {
    key: "currency",
    header: "Currency",
    width: "100px",
    cell: (row) => row.currency,
  },
  {
    key: "country",
    header: "Country",
    width: "100px",
    cell: (row) => row.country,
  },
  {
    key: "updated",
    header: "Last updated",
    width: "180px",
    cell: (row) => <span className="tabular-nums">{row.updated}</span>,
  },
];

function Fields({ fields }: { fields: readonly ProfileField[] }) {
  return (
    <dl className="m-0 flex flex-col">
      {fields.map((field) => (
        <div
          key={field.label}
          className="grid min-h-8 grid-cols-[140px_minmax(0,1fr)] items-center gap-2"
        >
          <dt className="text-ggc-body text-ggc-ink-muted">{field.label}</dt>
          <dd className="m-0 flex min-w-0 flex-wrap items-center gap-1.5">
            <span
              className={`[overflow-wrap:anywhere] ${
                field.mono
                  ? "font-ggc-mono text-ggc-id-body"
                  : "text-ggc-body text-ggc-ink"
              }`}
            >
              {field.value}
            </span>
            {field.pill ? <MemberPillView pill={field.pill} /> : null}
            {field.copy ? (
              <CopyButton
                value={field.copy.text}
                label={field.copy.label}
                size={28}
              />
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ContactList({
  title,
  lines,
  pill,
  legacy,
}: {
  title: string;
  lines: readonly { display: string; copy: string }[];
  pill: MemberProfileModel["emailPill"];
  legacy: {
    label: string;
    display: string;
    copy: string;
    copyLabel: string;
    linked: boolean;
  } | null;
}) {
  return (
    <section className="border-ggc-line rounded-ggc-xl flex min-w-0 flex-col gap-3 border px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">{title}</h3>
        {pill ? <MemberPillView pill={pill} /> : null}
      </div>
      {lines.length === 0 ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">—</p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-2 p-0">
          {lines.map((line, index) => (
            <li key={line.copy} className="flex items-center gap-2">
              <span className="bg-ggc-subtle text-ggc-caption text-ggc-ink-muted rounded-ggc-sm flex h-6 min-w-6 items-center justify-center">
                {index + 1}
              </span>
              <span className="text-ggc-body text-ggc-ink min-w-0 break-all">
                {line.display}
              </span>
              <CopyButton
                value={line.copy}
                label={`Copy ${title.toLowerCase()} ${index + 1}`}
                size={28}
              />
            </li>
          ))}
        </ol>
      )}
      {legacy ? (
        <div className="border-ggc-line flex flex-col gap-1 border-t pt-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-ggc-caption text-ggc-ink-muted m-0">
              {legacy.label}
            </p>
            {legacy.linked ? (
              <MemberPillView pill={{ label: "Linked", tone: "neutral" }} />
            ) : null}
          </div>
          <p className="text-ggc-body text-ggc-ink m-0 flex items-center gap-2 break-all">
            {legacy.display}
            <CopyButton
              value={legacy.copy}
              label={legacy.copyLabel}
              size={28}
            />
          </p>
        </div>
      ) : null}
    </section>
  );
}

export default function MemberProfilePage({
  model,
  links,
}: {
  model: MemberProfileModel;
  links: MemberLinks;
}) {
  const queryClient = useQueryClient();
  const showMockOtpHint = shouldShowMockOtpHint();
  return (
    <div className="flex flex-col gap-5">
      <BackLink href={links.hub} label={model.heading} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
          Profile details
        </h1>
        {model.deleted ? (
          <Button variant="secondary" size="header" disabled>
            Edit details
          </Button>
        ) : (
          <ButtonLink href={links.edit} variant="secondary" size="header">
            Edit details
          </ButtonLink>
        )}
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="border-ggc-line rounded-ggc-xl flex flex-col gap-2 border px-4 py-3">
          <h2 className="text-ggc-body text-ggc-ink m-0 font-bold">User ID</h2>
          <p className="font-ggc-mono text-ggc-id-body text-ggc-ink m-0 flex items-center gap-1 break-all">
            {model.userId || "—"}
            {model.userId ? (
              <CopyButton value={model.userId} label="Copy user ID" size={28} />
            ) : null}
          </p>
        </section>
        <section className="border-ggc-line rounded-ggc-xl flex flex-col gap-2 border px-4 py-3">
          <h2 className="text-ggc-body text-ggc-ink m-0 font-bold">Wallet</h2>
          <p className="font-ggc-mono text-ggc-id-body text-ggc-ink m-0 flex items-center gap-1 break-all">
            {model.wallet || "—"}
            {model.wallet ? (
              <CopyButton
                value={model.wallet}
                label="Copy wallet address"
                size={28}
              />
            ) : null}
          </p>
        </section>
        <ContactList
          title="Email addresses"
          lines={model.emails}
          pill={model.emailPill}
          legacy={
            model.legacyEmail
              ? {
                  label: "MyCashback email (legacy record)",
                  display: model.legacyEmail.value,
                  copy: model.legacyEmail.value,
                  copyLabel: "Copy MyCashback email",
                  linked: model.legacyEmail.linked,
                }
              : null
          }
        />
        <ContactList
          title="Phone numbers"
          lines={model.phones}
          pill={model.phonePill}
          legacy={
            model.legacyPhone
              ? {
                  label: "MyCashback phone (legacy record)",
                  display: model.legacyPhone.display,
                  copy: model.legacyPhone.copy,
                  copyLabel: "Copy MyCashback phone",
                  linked: true,
                }
              : null
          }
        />
      </div>
      <section className="flex flex-col gap-3">
        <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
          General information
        </h2>
        <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-2">
          {model.cards.map((card) => (
            <section
              key={card.title}
              className="border-ggc-line rounded-ggc-xl flex flex-col gap-2 border px-4 py-3"
            >
              <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">
                {card.title}
              </h3>
              <Fields fields={card.fields} />
            </section>
          ))}
        </div>
      </section>
      <AdminMyCashbackLinkCard
        userId={model.userId}
        linked={model.linkedMyCashback}
        showMockOtpHint={showMockOtpHint}
        onLinked={() => {
          void queryClient.invalidateQueries({
            queryKey: ["getWithdrawDetail"],
          });
          void queryClient.invalidateQueries({
            queryKey: ["mycashbackUserProfile"],
          });
        }}
      />
      <MyCashbackSection block={model.myCashback} />
    </div>
  );
}

function MyCashbackSection({
  block,
}: {
  block: MemberProfileModel["myCashback"];
}) {
  if (block.state === "empty") return null;
  return (
    <section className="border-ggc-line rounded-ggc-xl flex flex-col gap-4 border px-4 py-4">
      <h2 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
        MyCashBack profile
      </h2>
      {block.state === "loading" ? (
        <p className="text-ggc-body text-ggc-ink-muted m-0">Loading…</p>
      ) : null}
      {block.state === "error" ? (
        <p className="text-ggc-body text-ggc-danger m-0">
          MyCashBack profile could not be loaded for this user ID.
        </p>
      ) : null}
      {block.state === "ready" ? (
        <>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Fields fields={block.fields} />
            <div className="flex flex-col gap-2">
              <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">
                Bonuses and metadata
              </h3>
              <Fields fields={block.bonuses} />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <h3 className="text-ggc-body text-ggc-ink m-0 font-bold">
              Balances
            </h3>
            {block.balances.length === 0 ? (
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
              />
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
