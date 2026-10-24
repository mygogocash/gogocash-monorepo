import type { ReactNode } from "react";

export type FeeValueItem = {
  label: string;
  value: ReactNode;
  /** One caption line: what the value does. */
  sub?: ReactNode;
};

/** A section's values in view mode: label, the value in bold, a caption under it. */
export default function FeeValues({
  items,
}: {
  items: readonly FeeValueItem[];
}) {
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-ggc-body text-ggc-ink-muted">{item.label}</dt>
          <dd className="text-ggc-card-title text-ggc-ink m-0 font-bold tabular-nums">
            {item.value}
          </dd>
          {item.sub ? (
            <dd className="text-ggc-caption text-ggc-ink-faint m-0">
              {item.sub}
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}
