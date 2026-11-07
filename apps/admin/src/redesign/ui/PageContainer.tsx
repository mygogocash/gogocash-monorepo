import type { ComponentPropsWithRef, ReactNode } from "react";

export type PageWidth = "wide" | "reading";

const WIDTH_CLASSES: Record<PageWidth, string> = {
  wide: "",
  reading: " max-w-[1040px]",
};

const GAP_CLASSES = {
  tight: "gap-5",
  roomy: "gap-6",
  loose: "gap-8",
} as const;

type Props = Omit<ComponentPropsWithRef<"div">, "className" | "children"> & {
  /**
   * `wide` fills the main panel (no maximum, the panel's own padding only):
   * lists, queues, tables, dashboards and reports. `reading` stops at 1040px
   * and sits in the middle: forms, settings, account and detail pages, where
   * a long line hurts.
   */
  width: PageWidth;
  /** The space between the page's blocks: `tight` 20px, `roomy` 24px (the default), `loose` 32px. */
  gap?: keyof typeof GAP_CLASSES;
  /** Extra classes for the page's own needs (`relative`, the type set). Never a width. */
  className?: string;
  children: ReactNode;
};

/**
 * The one page container (#5707): every redesign page sits in it, instead of
 * writing its own `mx-auto w-full max-w-[...px]`. The frame puts no width cap
 * on the main panel, so a `wide` page uses the whole window and a `reading`
 * page keeps its measure. Below 1040px the two look the same. Prose inside a
 * wide page keeps its own measure (about 75ch).
 */
export default function PageContainer({
  width,
  gap = "roomy",
  className,
  children,
  ...rest
}: Props) {
  const extra = className ? `${className} ` : "";
  return (
    <div
      data-page-width={width}
      className={`${extra}mx-auto flex w-full min-w-0 flex-col ${GAP_CLASSES[gap]}${WIDTH_CLASSES[width]}`}
      {...rest}
    >
      {children}
    </div>
  );
}
