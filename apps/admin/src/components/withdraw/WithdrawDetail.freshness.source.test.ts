import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The admin QueryClient defaults to `refetchOnMount: false` with a 30-minute
 * gcTime. On this page that meant an operator returning to a withdrawal within
 * half an hour saw the cached status and balances — even after another admin
 * had acted on it — on the exact figures checked before releasing a payout.
 */
const source = readFileSync(join(__dirname, "WithdrawDetail.tsx"), "utf8");

function queryBlock(key: string): string {
  const start = source.indexOf(`queryKey: ["${key}", id]`);
  expect(start).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf("});", start));
}

describe("WithdrawDetail money queries refetch on every mount", () => {
  it.each(["getWithdrawDetail", "MCBDetail", "ggcWithdrawable"])(
    "%s overrides the global refetchOnMount: false",
    (key) => {
      expect(queryBlock(key)).toMatch(/refetchOnMount:\s*"always"/);
    },
  );
});
