"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useDocumentTitle } from "../frame/documentTitle";
import { FrameIcon, type FrameIconName } from "../frame/frameIcons";
import { ButtonLink, IconButton } from "../ui/Button";
import Button from "../ui/Button";
import { CopyButton } from "../ui/IdCopy";
import StatusPill from "../ui/StatusPill";

import type { MemberLinks } from "./memberLinks";
import MemberTimeline from "./MemberTimeline";
import {
  DELETE_NOTE,
  type AttentionItem,
  type HeaderStat,
  type HubCard,
  type HubRow,
  type MemberHubModel,
  type MemberPill,
} from "./memberModel";

// The board's icon tiles (MemberC.dc.html, LOOK).
const TILE = {
  pending: "bg-ggc-warning-soft text-ggc-warning",
  neutral: "bg-ggc-subtle text-ggc-ink-muted",
  plus: "bg-ggc-plus-soft text-ggc-plus",
  accent: "bg-ggc-accent-soft text-ggc-accent",
  // design-ok: #EAF0FB and #FDEDE6 are the board's info and rejected fills;
  // the info-soft and danger-soft tokens are a shade off. In dark the soft
  // tokens take over, or the dark inks sit on a light fill at 1.7:1 (#5705).
  info: "bg-[#EAF0FB] dark:bg-ggc-info-soft text-ggc-info",
  danger: "bg-[#FDEDE6] dark:bg-ggc-danger-soft text-ggc-danger",
} as const;

// control-ok: the board's 32px Review, 14px each side, filled in the accent.
const REVIEW =
  "inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-ggc-md border border-ggc-accent bg-ggc-accent px-3.5 font-ggc text-ggc-control-sm font-medium text-ggc-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/** The board's row pill is the slim one; a card head draws the full size. */
export function MemberPillView({
  pill,
  slim = true,
}: {
  pill: MemberPill;
  slim?: boolean;
}) {
  if ("status" in pill) return <StatusPill status={pill.status} slim={slim} />;
  return (
    <StatusPill
      label={pill.label}
      tone={pill.tone}
      toneClass={"toneClass" in pill ? pill.toneClass : undefined}
      slim={slim}
    />
  );
}

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="text-ggc-body text-ggc-accent focus-visible:outline-ggc-focus inline-flex items-center gap-1.5 self-start font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <FrameIcon name="arrowLeft" size={16} strokeWidth={2} />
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

/**
 * The board's card rows: a label column of the card's own width and the
 * value cell. A copy button sits at the end of the value cell, inside the dd
 * (#5707, axe definition-list). It is 28px from 768px and 44px below (#5707).
 * When any row in the card copies, a row with no copy ends its value cell with
 * a spacer of the same width instead, so the values line up. A one-line value
 * cell centres its contents, so the value stays level with its label beside
 * the button (#5797 review r1, M1).
 */
function Rows({
  rows,
  labelWidth,
}: {
  rows: readonly HubRow[];
  labelWidth: number;
}) {
  const copyColumn = rows.some((row) => row.copy);
  const columns = `${labelWidth}px minmax(0, 1fr)`;
  return (
    <dl className="m-0 flex min-h-0 flex-col gap-0.5">
      {rows.map((row, index) => {
        const tall = Boolean(row.sub);
        return (
          <div
            key={`${row.label}-${index}`}
            className={`grid min-h-8 shrink-0 gap-3 ${tall ? "items-start py-[5px]" : "items-center"}`}
            style={{ gridTemplateColumns: columns }}
          >
            <dt className="text-ggc-body text-ggc-ink-muted">{row.label}</dt>
            <dd
              className={`m-0 flex min-w-0 gap-3 ${tall ? "items-start" : "items-center"}`}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <span
                    className={`[overflow-wrap:anywhere] ${row.strong ? "font-bold" : ""} ${
                      row.mono
                        ? "font-ggc-mono text-ggc-id-body text-ggc-ink"
                        : "text-ggc-body text-ggc-ink"
                    }`}
                  >
                    {row.value}
                  </span>
                  {row.pill ? <MemberPillView pill={row.pill} /> : null}
                  {/* #5797 review r2, M1: the aside wraps like the value, or
                      an IPv6 sign-in IP runs past the card's border. */}
                  {row.aside ? (
                    <span
                      className={`text-ggc-caption text-ggc-ink-faint ml-auto [overflow-wrap:anywhere] ${
                        row.asideMono ? "font-ggc-mono" : ""
                      }`}
                    >
                      {row.aside}
                    </span>
                  ) : null}
                </span>
                {row.sub ? (
                  <span className="text-ggc-caption text-ggc-ink-faint [overflow-wrap:anywhere]">
                    {row.sub}
                  </span>
                ) : null}
              </span>
              {/* #5707: the copy button lives in the dd, never loose in the
                  dl. In a card that copies, a row with none keeps a spacer
                  as wide as Copy (28px, 44px below 768px) so values stay
                  aligned. */}
              {row.copy ? (
                <CopyButton
                  value={row.copy.text}
                  label={row.copy.label}
                  size={28}
                />
              ) : copyColumn ? (
                <span
                  aria-hidden="true"
                  className="h-7 w-7 shrink-0 max-md:w-11"
                />
              ) : null}
            </dd>
          </div>
        );
      })}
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
  list,
  line = "border-ggc-line",
  wide,
  children,
}: {
  title: string;
  icon: FrameIconName;
  tile: string;
  count?: string | null;
  href?: string | null;
  /** The board's list cards: at least 340px, taller when a row needs it. */
  list?: boolean;
  line?: string;
  /** Needs attention runs across both columns. */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`rounded-ggc-2xl bg-ggc-surface flex min-w-0 flex-col gap-3.5 border px-5 py-[18px] ${line} ${
        list ? "min-h-[340px]" : ""
      } ${wide ? "col-span-full" : ""}`}
    >
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className={`rounded-ggc-md flex h-8 w-8 shrink-0 items-center justify-center ${tile}`}
        >
          <FrameIcon name={icon} size={18} strokeWidth={1.75} />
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
    <ul className="m-0 flex list-none flex-col p-0">
      {items.map((item, index) => (
        <li
          key={item.id}
          className={`flex flex-wrap items-center gap-3 py-3 ${
            index > 0 ? "border-ggc-line border-t" : ""
          }`}
        >
          <span
            aria-hidden="true"
            className={`rounded-ggc-lg flex h-9 w-9 shrink-0 items-center justify-center ${TILE.pending}`}
          >
            <FrameIcon name="wallet" size={18} strokeWidth={1.75} />
          </span>
          <span className="flex min-w-0 flex-[1_1_220px] flex-col">
            <span className="text-ggc-body text-ggc-ink font-bold">
              {item.title}
            </span>
            <span className="text-ggc-caption text-ggc-ink-faint">
              {item.sub}
            </span>
          </span>
          <span className="text-ggc-body text-ggc-ink font-bold">
            {item.amount}
          </span>
          <Link href={href} className={REVIEW}>
            Review
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * #5723 slice 2.4: the hub reads no message for this card, so a hub visit
 * writes no access-log row; the Messages page reads, and logs, on its own.
 */
const MESSAGES_NOTE =
  "What GoGoCash sent this member by email, push, LINE and in-app, and what the email provider reported. Only Super Admins see it, and each look is logged.";

function Note({ children }: { children: string }) {
  return <p className="text-ggc-body text-ggc-ink-muted m-0">{children}</p>;
}

function HubCardView({ card, links }: { card: HubCard; links: MemberLinks }) {
  switch (card.kind) {
    case "attention":
      return (
        <Card
          title="Needs attention"
          icon="warning"
          tile={TILE.pending}
          count={card.count}
          line="border-ggc-notice-line"
          wide
        >
          <Attention items={card.items} href={links.withdrawals} />
        </Card>
      );
    case "profile":
      return (
        <Card
          title="Profile details"
          icon="user"
          tile={TILE.neutral}
          href={links.profile}
        >
          <Rows rows={card.rows} labelWidth={110} />
        </Card>
      );
    case "benefits":
      return (
        <Card
          title="Benefits and scoring"
          icon="shield"
          tile={TILE.plus}
          href={links.benefits}
        >
          <Rows rows={card.rows} labelWidth={130} />
        </Card>
      );
    case "wallet":
      return (
        <Card
          title="Wallet and conversions"
          icon="coins"
          tile={TILE.accent}
          href={links.wallet}
        >
          <div className="rounded-ggc-lg bg-ggc-subtle flex flex-col gap-0.5 px-4 py-3.5">
            <span className="text-ggc-body text-ggc-ink-muted">
              GoGoCash withdrawable
            </span>
            <span className="text-ggc-page-title text-ggc-ink font-bold">
              {card.hero}
            </span>
            {card.heroSub ? (
              <span className="text-ggc-caption text-ggc-ink-faint">
                {card.heroSub}
              </span>
            ) : null}
          </div>
          <Rows rows={card.rows} labelWidth={150} />
        </Card>
      );
    case "withdrawals":
      return (
        <Card
          title="Withdrawals"
          icon="wallet"
          tile={TILE.pending}
          count={card.pendingCount}
          href={links.withdrawals}
          list
        >
          {card.rows.length > 0 ? (
            <Rows rows={card.rows} labelWidth={140} />
          ) : (
            <Note>No withdrawals yet.</Note>
          )}
        </Card>
      );
    case "activity":
      return (
        <Card
          title="Activity"
          icon="pulse"
          tile={TILE.neutral}
          href={links.activity}
          list
        >
          {card.note ? (
            <Note>{card.note}</Note>
          ) : (
            <MemberTimeline items={card.items} />
          )}
        </Card>
      );
    case "login":
      return (
        <Card
          title="Login and tracking history"
          icon="clock"
          tile={TILE.neutral}
          href={links.login}
          list
        >
          {card.rows.length > 0 ? (
            <Rows rows={card.rows} labelWidth={150} />
          ) : null}
          {/* #3478: a read that failed is said under the rows it left out. */}
          {card.note ? <Note>{card.note}</Note> : null}
        </Card>
      );
    case "referrals":
      return (
        <Card
          title="Referrals"
          icon="users"
          tile={TILE.info}
          href={links.referrals}
        >
          <Rows rows={card.rows} labelWidth={150} />
        </Card>
      );
    case "messages":
      return (
        <Card
          title="Messages"
          icon="bell"
          tile={TILE.neutral}
          href={links.messages}
        >
          <Note>{MESSAGES_NOTE}</Note>
        </Card>
      );
    case "delete":
      return (
        <Card
          title="Delete personal data"
          icon="lock"
          tile={TILE.danger}
          // design-ok: #F3C2AE is the board's danger line, as on its button.
          // Dark mixes the danger ink into the card instead (#5705).
          line="border-[#F3C2AE] dark:border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-surface))]"
        >
          <div className="flex flex-1 flex-col items-start justify-between gap-3">
            <p className="text-ggc-body text-ggc-ink-muted m-0">
              {DELETE_NOTE}
            </p>
            <ButtonLink
              href={links.deleteData}
              variant="dangerOutline"
              size="header"
              className="font-bold"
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

/**
 * The head's More actions. Its one item today is "Merge with another account"
 * (#4337, board 1A), for a Super Admin with the `merge` piece on. Without an
 * item it is drawn as the board has it, and does not open.
 */
function MoreActions({ mergeHref }: { mergeHref: string | null }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const firstItemRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!open) return;
    firstItemRef.current?.focus();
    const onPointer = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!mergeHref) {
    return (
      <IconButton
        label="More actions"
        icon="more"
        size={36}
        bordered
        strokeWidth={2.5}
        aria-disabled="true"
      />
    );
  }
  return (
    <div
      ref={wrapRef}
      className="relative"
      // Tab out of the menu closes it (the menu-button pattern; Shift+Tab is
      // on the menu below). A blur with no new target (a click on nothing,
      // the window losing focus, a click on More actions in Safari) is left
      // to the click-outside and Esc handlers above.
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next && !wrapRef.current?.contains(next)) setOpen(false);
      }}
    >
      <IconButton
        ref={buttonRef}
        label="More actions"
        icon="more"
        size={36}
        bordered
        strokeWidth={2.5}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      />
      {open ? (
        <div
          role="menu"
          aria-label="More actions"
          // Shift+Tab from the item lands on More actions, still inside the
          // wrapper, so the blur above keeps the menu open. Close it here and
          // move focus where Shift+Tab goes. Tab forward leaves the wrapper,
          // and the blur closes it.
          onKeyDown={(event) => {
            if (event.key !== "Tab" || !event.shiftKey) return;
            event.preventDefault();
            setOpen(false);
            buttonRef.current?.focus();
          }}
          className="border-ggc-line bg-ggc-surface-raised rounded-ggc-md shadow-ggc-panel absolute top-9 right-0 z-20 flex min-w-[200px] flex-col border py-1"
        >
          <Link
            ref={firstItemRef}
            href={mergeHref}
            role="menuitem"
            // The list-row focus ring (TransactionalEmailsPage), inset so the
            // menu's edge does not cut it.
            className="text-ggc-body text-ggc-ink hover:bg-ggc-subtle focus-visible:outline-ggc-focus px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
          >
            Merge with another account
          </Link>
        </div>
      ) : null}
    </div>
  );
}

export default function MemberHub({
  model,
  links,
  sample = false,
  mergeHref = null,
}: {
  model: MemberHubModel;
  links: MemberLinks;
  /** The dashed "Sample data" chip, while the page reads the mock API. */
  sample?: boolean;
  /** More actions › Merge with another account; null leaves the menu shut. */
  mergeHref?: string | null;
}) {
  useDocumentTitle(model.heading);
  return (
    <div className="flex flex-col gap-5">
      <BackLink
        href={links.origin.href}
        label={`Back to ${links.origin.label}`}
      />
      <section
        aria-label="Member"
        className="border-ggc-line rounded-ggc-2xl flex flex-col gap-[18px] border px-6 py-5"
      >
        <div className="flex flex-wrap items-center gap-4">
          <span
            aria-hidden="true"
            className="bg-ggc-accent-soft text-ggc-section-title text-ggc-accent-strong flex h-14 w-14 items-center justify-center rounded-full font-bold"
          >
            {model.initials}
          </span>
          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-ggc-page-title text-ggc-ink m-0 font-bold [overflow-wrap:anywhere]">
                {model.heading}
              </h1>
              {sample ? (
                <span className="rounded-ggc-pill border-ggc-line-strong text-ggc-caption text-ggc-ink-muted border border-dashed px-2.5 py-0.5">
                  Sample data
                </span>
              ) : null}
            </div>
            {model.subtitle ? (
              <p className="text-ggc-body text-ggc-ink-muted m-0 [overflow-wrap:anywhere]">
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
          <MoreActions mergeHref={mergeHref} />
        </div>
        {model.stats.length > 0 ? (
          <dl className="border-ggc-line m-0 flex flex-wrap gap-x-10 gap-y-3 border-t pt-4">
            {model.stats.map((stat) => (
              <Stat key={stat.label} stat={stat} />
            ))}
          </dl>
        ) : null}
      </section>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(400px,100%),1fr))] items-stretch gap-4">
        {model.cards.map((card) => (
          <HubCardView key={card.kind} card={card} links={links} />
        ))}
      </div>
    </div>
  );
}

export { BackLink };
