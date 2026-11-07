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
   * every page with a list, a table, a queue, a dashboard, a report or a
   * member's detail. `reading` stops at 1040px and sits in the middle: a page
   * that is a form and nothing else (create, edit, settings, account), where
   * a long field hurts. A page with a DataTable is never `reading`
   * (`pageContainer.guard.test.ts` pins each page's width).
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
 * page keeps its measure. Below 1040px the two look the same. On a wide page
 * the header's subtitle keeps a 75ch measure (PageHeader); a Notice and a
 * section's sentence still run the page's width.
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
