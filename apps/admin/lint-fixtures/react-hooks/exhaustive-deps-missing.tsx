import { useMemo } from "react";

/**
 * The hook-deps guard's positive control (src/redesign/ui/hookDeps.guard.test.ts):
 * the #5812 shape, a memo that reads `pageSize` but leaves it out of its
 * dependency list. The guard must report exactly this one missing dependency.
 */
export function ExhaustiveDepsMissingFixture({
  pageSize,
  rows,
}: {
  pageSize: number;
  rows: string[];
}) {
  const visible = useMemo(() => rows.slice(0, pageSize), [rows]);
  return <output>{visible.length}</output>;
}
