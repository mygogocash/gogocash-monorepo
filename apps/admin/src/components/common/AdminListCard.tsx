import { type KeyboardEvent, type ReactNode } from "react";

import CopyButton from "@/components/ui/CopyButton";

export type AdminListCardFact = {
  label: string;
  value: ReactNode;
  /**
   * #9005: the text a one-tap copy button at the end of the row puts on the
   * clipboard (a bare amount, an account number). Spaces around it are
   * dropped. Blank or missing means no button.
   */
  copy?: string | null;
  /** The copy button's name; defaults to "Copy <label>". */
  copyTitle?: string;
  /** Draws the value large: the one figure the card is read for. */
  emphasis?: boolean;
};

export type AdminListCardProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  status?: ReactNode;
  facts?: AdminListCardFact[];
  actions?: ReactNode;
  leading?: ReactNode;
  onClick?: () => void;
};

/**
 * Phone/tablet stand-in for one admin table row. Desktop lists keep the table;
 * this card is shown below `lg` (1024px). Actions must stopPropagation so the
 * row click does not fire when opening the menu.
 */
export function AdminListCard({
  title,
  subtitle,
  status,
  facts,
  actions,
  leading,
  onClick,
}: AdminListCardProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onClick) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onClick();
    }
  };

  return (
    <article
      className="rounded-2xl border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-white/[0.03]"
      onClick={onClick}
      onKeyDown={onClick ? handleKeyDown : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      {/*
        #9005: at 390px the name, the status badge and the Actions menu shared
        one row, so a long unbroken name ran under the badge. Below 640px the
        name block now takes its own row and wraps anywhere, and the status and
        Actions share the row under it (Actions at the end). From 640px the
        three fit side by side again. The DOM keeps reading order, so focus
        order matches what is drawn. The status wrapper carries
        `data-slot="status"`, so tests find the slot by name, not by its
        place next to the title.
      */}
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-start gap-3 max-sm:basis-full">
          {leading ? <div className="shrink-0">{leading}</div> : null}
          <div className="min-w-0 flex-1">
            <h3 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere] text-gray-900 dark:text-white">
              {title}
            </h3>
            {subtitle ? (
              <div className="mt-1 text-xs [overflow-wrap:anywhere] text-gray-500 dark:text-gray-400">
                {subtitle}
              </div>
            ) : null}
          </div>
        </div>
        {status ? (
          <div className="shrink-0 max-sm:self-center" data-slot="status">
            {status}
          </div>
        ) : null}
        {actions ? (
          /*
            Both events, not just the click. `handleKeyDown` above fires the row
            handler on Enter and Space from anywhere inside the card, so a
            keyboard operator pressing the Actions trigger opened the row rather
            than the menu — on the withdraw queue, the payout modal. The click
            guard alone had hidden that for pointer users only.
          */
          <div
            className="ml-auto shrink-0"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {facts && facts.length > 0 ? (
        /*
          #9005: one line per fact, the label in a fixed column and the value
          beside it, so a phone reads the card top to bottom without the
          label-above-value stack doubling its height. A copy button sits at
          the end of its own row, so every copy lands in one column.
        */
        <dl className="mt-3 grid grid-cols-1 gap-2 border-t border-gray-100 pt-3 dark:border-gray-800">
          {facts.map((fact) => {
            const copy = fact.copy?.trim();
            return (
              <div
                key={fact.label}
                className="grid min-w-0 grid-cols-[5.5rem_minmax(0,1fr)] items-baseline gap-x-3"
              >
                <dt className="text-xs font-medium text-gray-500 dark:text-gray-400">
                  {fact.label}
                </dt>
                <dd
                  className={`flex min-w-0 items-center justify-between gap-2 text-gray-900 dark:text-gray-100 ${
                    fact.emphasis
                      ? "text-head-md font-semibold tabular-nums"
                      : "text-sm"
                  }`}
                >
                  <span className="min-w-0 break-words">{fact.value}</span>
                  {/* The card grows with its rows, so it can take the 44px
                      phone chip that a table row cannot. */}
                  {copy ? (
                    <CopyButton
                      value={copy}
                      title={
                        fact.copyTitle ?? `Copy ${fact.label.toLowerCase()}`
                      }
                      phoneTarget
                    />
                  ) : null}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : null}
    </article>
  );
}
