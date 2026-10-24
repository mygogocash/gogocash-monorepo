"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import { ButtonLink } from "../ui/Button";
import Button from "../ui/Button";
import { CopyButton } from "../ui/IdCopy";
import StatusPill from "../ui/StatusPill";

import type { MemberLinks } from "./memberLinks";
import {
  DELETE_NOTE,
  type AttentionItem,
  type HeaderStat,
  type HubCard,
  type HubRow,
  type MemberHubModel,
  type MemberPill,
} from "./memberModel";

const TILE = {
  attention: "bg-ggc-warning-soft text-ggc-warning",
  profile: "bg-ggc-subtle text-ggc-ink-muted",
  benefits: "bg-ggc-plus-soft text-ggc-plus",
  wallet: "bg-ggc-accent-soft text-ggc-accent",
  withdrawals: "bg-ggc-warning-soft text-ggc-warning",
  referrals: "bg-ggc-info-soft text-ggc-info",
  delete: "bg-ggc-danger-soft text-ggc-danger",
} as const;

export function MemberPillView({ pill }: { pill: MemberPill }) {
  if ("status" in pill) return <StatusPill status={pill.status} />;
  return <StatusPill label={pill.label} tone={pill.tone} />;
}

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus inline-flex items-center gap-1.5 self-start font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <FrameIcon
        name="chevronRight"
        size={16}
        strokeWidth={2}
        className="rotate-180"
      />
      {label}
    </Link>
  );
}

function Stat({ stat }: { stat: HeaderStat }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-ggc-caption text-ggc-ink-muted">{stat.label}</dt>
      <dd className="text-ggc-body text-ggc-ink m-0 flex items-center gap-1.5 font-medium">
        {stat.value}
        {stat.pill ? <MemberPillView pill={stat.pill} /> : null}
      </dd>
    </div>
  );
}

function Rows({ rows }: { rows: readonly HubRow[] }) {
  return (
    <dl className="m-0 flex flex-col">
      {rows.map((row, index) => (
        <div
          key={`${row.label}-${index}`}
          className="grid grid-cols-[140px_minmax(0,1fr)] items-start gap-2 py-1"
        >
          <dt className="text-ggc-body text-ggc-ink-muted">{row.label}</dt>
          <dd className="m-0 flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                className={`${row.strong ? "font-bold" : ""} ${
                  row.mono
                    ? "font-ggc-mono text-ggc-id-body break-all"
                    : "text-ggc-body text-ggc-ink"
                }`}
              >
                {row.value}
              </span>
              {row.pill ? <MemberPillView pill={row.pill} /> : null}
              {row.aside ? (
                <span
                  className={`text-ggc-caption text-ggc-ink-faint ${
                    row.label === "MyCashback" ? "font-ggc-mono" : ""
                  }`}
                >
                  {row.aside}
                </span>
              ) : null}
              {row.copy ? (
                <CopyButton
                  value={row.copy.text}
                  label={row.copy.label}
                  size={28}
                />
              ) : null}
            </span>
            {row.sub ? (
              <span className="text-ggc-caption text-ggc-ink-faint">
                {row.sub}
              </span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Count({ children }: { children: string }) {
  return (
    <span className="rounded-ggc-pill bg-ggc-warning-soft text-ggc-caption text-ggc-warning px-2 py-0.5 font-medium">
      {children}
    </span>
  );
}

function Card({
  title,
  icon,
  tile,
  count,
  href,
  fixed,
  danger,
  children,
}: {
  title: string;
  icon: FrameIconName;
  tile: string;
  count?: string | null;
  href?: string | null;
  fixed?: boolean;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`rounded-ggc-2xl bg-ggc-surface flex min-w-0 flex-col gap-3.5 border px-5 py-4 ${
        danger ? "border-ggc-danger-soft" : "border-ggc-line"
      } ${fixed ? "h-[340px] overflow-hidden" : ""} ${
        title === "Needs attention" ? "xl:col-span-2" : ""
      }`}
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className={`rounded-ggc-md flex h-8 w-8 shrink-0 items-center justify-center ${tile}`}
        >
          <FrameIcon name={icon} size={18} />
        </span>
        <h2 className="text-ggc-card-title text-ggc-ink m-0 flex-1 font-bold">
          {title}
        </h2>
        {count ? <Count>{count}</Count> : null}
        {href ? (
          <ButtonLink
            href={href}
            variant="text"
            trailingIcon="chevronRight"
            aria-label={`View all ${title}`}
          >
            View all
          </ButtonLink>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Attention({
  items,
  href,
}: {
  items: readonly AttentionItem[];
  href: string;
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {items.map((item) => (
        <li
          key={item.id}
          className="flex flex-wrap items-center justify-between gap-3"
        >
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ggc-body text-ggc-ink font-bold">
              {item.title}
            </span>
            <span className="text-ggc-caption text-ggc-ink-muted">
              {item.sub}
            </span>
          </span>
          <span className="flex items-center gap-3">
            <span className="text-ggc-body text-ggc-ink font-bold tabular-nums">
              {item.amount}
            </span>
            <ButtonLink href={href} variant="secondary" size="sm">
              Review
            </ButtonLink>
          </span>
        </li>
      ))}
    </ul>
  );
}

function HubCardView({ card, links }: { card: HubCard; links: MemberLinks }) {
  switch (card.kind) {
    case "attention":
      return (
        <Card
          title="Needs attention"
          icon="flag"
          tile={TILE.attention}
          count={card.count}
        >
          <Attention items={card.items} href={links.withdrawals} />
        </Card>
      );
    case "profile":
      return (
        <Card
          title="Profile details"
          icon="users"
          tile={TILE.profile}
          href={links.profile}
        >
          <Rows rows={card.rows} />
        </Card>
      );
    case "benefits":
      return (
        <Card
          title="Benefits and scoring"
          icon="shield"
          tile={TILE.benefits}
          href={links.benefits}
        >
          <Rows rows={card.rows} />
        </Card>
      );
    case "wallet":
      return (
        <Card
          title="Wallet and conversions"
          icon="wallet"
          tile={TILE.wallet}
          href={links.wallet}
        >
          <div className="rounded-ggc-lg bg-ggc-subtle flex flex-col gap-0.5 px-4 py-3.5">
            <span className="text-ggc-body text-ggc-ink-muted">
              GoGoCash withdrawable
            </span>
            <span className="text-ggc-section-title text-ggc-ink font-bold tabular-nums">
              {card.hero}
            </span>
            {card.heroSub ? (
              <span className="text-ggc-caption text-ggc-ink-muted">
                {card.heroSub}
              </span>
            ) : null}
          </div>
          <Rows rows={card.rows} />
        </Card>
      );
    case "withdrawals":
      return (
        <Card
          title="Withdrawals"
          icon="receipt"
          tile={TILE.withdrawals}
          count={card.pendingCount}
          href={links.withdrawals}
          fixed
        >
          {card.rows.length > 0 ? (
            <Rows rows={card.rows} />
          ) : (
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              No withdrawals yet.
            </p>
          )}
        </Card>
      );
    case "referrals":
      return (
        <Card
          title="Referrals"
          icon="link"
          tile={TILE.referrals}
          href={links.referrals}
        >
          <Rows rows={card.rows} />
        </Card>
      );
    case "delete":
      return (
        <Card
          title="Delete personal data"
          icon="lock"
          tile={TILE.delete}
          danger
        >
          <div className="flex flex-1 flex-col items-start justify-between gap-3">
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {DELETE_NOTE}
            </p>
            <ButtonLink
              href={links.deleteData}
              variant="dangerOutline"
              size="header"
            >
              Delete personal data
            </ButtonLink>
          </div>
        </Card>
      );
    default: {
      const unreachable: never = card;
      return unreachable;
    }
  }
}

export default function MemberHub({
  model,
  links,
}: {
  model: MemberHubModel;
  links: MemberLinks;
}) {
  return (
    <div className="flex flex-col gap-5">
      <BackLink href={links.origin.href} label={links.origin.label} />
      <section
        aria-label="Member"
        className="border-ggc-line rounded-ggc-2xl flex flex-col gap-4 border px-6 py-5"
      >
        <div className="flex flex-wrap items-center gap-4">
          <span
            aria-hidden="true"
            className="bg-ggc-accent-soft text-ggc-section-title text-ggc-accent-strong flex h-14 w-14 items-center justify-center rounded-full font-bold"
          >
            {model.initials}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold">
              {model.heading}
            </h1>
            {model.subtitle ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0">
                {model.subtitle}
              </p>
            ) : null}
          </div>
          {model.deleted ? (
            <Button variant="secondary" size="header" disabled>
              Edit member
            </Button>
          ) : (
            <ButtonLink href={links.edit} variant="secondary" size="header">
              Edit member
            </ButtonLink>
          )}
        </div>
        {model.stats.length > 0 ? (
          <dl className="border-ggc-line m-0 flex flex-wrap gap-x-10 gap-y-3 border-t pt-4">
            {model.stats.map((stat) => (
              <Stat key={stat.label} stat={stat} />
            ))}
          </dl>
        ) : null}
      </section>
      <div className="grid grid-cols-1 items-stretch gap-4 xl:grid-cols-2">
        {model.cards.map((card) => (
          <HubCardView
            key={card.kind === "attention" ? "attention" : card.kind}
            card={card}
            links={links}
          />
        ))}
      </div>
    </div>
  );
}

export { BackLink };
