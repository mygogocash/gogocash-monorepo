import { type KeyboardEvent, type ReactNode } from "react";

export type AdminListCardFact = {
  label: string;
  value: ReactNode;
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
      <div className="flex items-start gap-3">
        {leading ? <div className="shrink-0">{leading}</div> : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="min-w-0 text-sm font-medium text-gray-900 dark:text-white">
              {title}
            </h3>
            {status ? <div className="shrink-0">{status}</div> : null}
          </div>
          {subtitle ? (
            <div className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {subtitle}
            </div>
          ) : null}
        </div>
        {actions ? (
          /*
            Both events, not just the click. `handleKeyDown` above fires the row
            handler on Enter and Space from anywhere inside the card, so a
            keyboard operator pressing the Actions trigger opened the row rather
            than the menu — on the withdraw queue, the payout modal. The click
            guard alone had hidden that for pointer users only.
          */
          <div
            className="shrink-0"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            {actions}
          </div>
        ) : null}
      </div>
      {facts && facts.length > 0 ? (
        <dl className="mt-3 grid grid-cols-1 gap-2">
          {facts.map((fact) => (
            <div key={fact.label} className="min-w-0">
              <dt className="text-xs font-medium text-gray-500 dark:text-gray-400">
                {fact.label}
              </dt>
              <dd className="mt-0.5 text-sm break-words text-gray-900 dark:text-gray-100">
                {fact.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </article>
  );
}
