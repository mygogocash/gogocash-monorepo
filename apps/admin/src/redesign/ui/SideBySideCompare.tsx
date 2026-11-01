import type { ReactNode } from "react";

import StatusPill from "./StatusPill";

/** One record's column heading. */
export type CompareSide = {
  /** The record, e.g. `<MemberCell name="somchai.k" id="665f0c0ffee00000000000a1" />`. */
  title: ReactNode;
  /** One control under it: Merge's "Keep this account" radio, or "Link to this member". */
  action?: ReactNode;
};

/** One fact, with both records' values. */
export type CompareRow = {
  /** The fact in sentence case: "Email", "Member since". Unique in the table. */
  label: string;
  left: ReactNode;
  right: ReactNode;
  /**
   * Whether both values are the same fact, decided by the page or the server
   * (a phone written two ways is still one phone). `true` draws the "Same on
   * both" pill; `false` says "Not the same" to screen readers; leave it out
   * for a fact that is not compared (a balance, a date).
   */
  same?: boolean;
};

export type SideBySideCompareProps = {
  /** The table's accessible name: "Compare the two accounts". */
  label: string;
  left: CompareSide;
  right: CompareSide;
  rows: readonly CompareRow[];
  /** Drawn between the two headings, e.g. Merge's swap button. */
  between?: ReactNode;
};

/**
 * The SideBySideCompare card: two records in two columns, one fact per row,
 * and a "Same on both" pill between the two values of a fact that matches
 * (the Merge board). A real table, so a screen reader reads each value with
 * its fact and its record. It needs about 640px: a page or a wide dialog,
 * never the 440px side panel.
 */
export default function SideBySideCompare({
  label,
  left,
  right,
  rows,
  between,
}: SideBySideCompareProps) {
  return (
    <div className="rounded-ggc-xl border-ggc-line overflow-x-auto border">
      <table
        aria-label={label}
        className="font-ggc text-ggc-body text-ggc-ink w-full table-fixed border-collapse tabular-nums"
      >
        <colgroup>
          <col className="w-40" />
          <col />
          <col className="w-32" />
          <col />
        </colgroup>
        <thead>
          <tr className="border-ggc-line bg-ggc-subtle border-b">
            <td className="px-4 py-3" />
            <SideHeading side={left} />
            <td className="px-2 py-3 text-center align-top">{between}</td>
            <SideHeading side={right} />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.label}
              className="border-ggc-line border-b last:border-b-0"
            >
              <th
                scope="row"
                className="text-ggc-ink-muted px-4 py-3 text-left align-top font-medium"
              >
                {row.label}
              </th>
              <td className="px-4 py-3 align-top [overflow-wrap:anywhere]">
                {row.left}
              </td>
              <td className="px-2 py-3 text-center align-top">
                {row.same === true ? (
                  <StatusPill label="Same on both" tone="positive" />
                ) : null}
                {row.same === false ? (
                  <span className="sr-only">Not the same</span>
                ) : null}
              </td>
              <td className="px-4 py-3 align-top [overflow-wrap:anywhere]">
                {row.right}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A record's column heading: the record, then its one control. */
function SideHeading({ side }: { side: CompareSide }) {
  return (
    <th scope="col" className="px-4 py-3 text-left align-top font-normal">
      <div className="flex min-w-0 flex-col items-start gap-2">
        {side.title}
        {side.action}
      </div>
    </th>
  );
}
