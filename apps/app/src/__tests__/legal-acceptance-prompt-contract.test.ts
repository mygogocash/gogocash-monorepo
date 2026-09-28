import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(srcRoot, rel), "utf8");

/** Every non-test `.ts`/`.tsx` under `apps/app/src`, as `src`-relative paths. */
function listSourceFiles(dir = srcRoot, prefix = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "__tests__") continue;
      out.push(...listSourceFiles(join(dir, entry.name), rel));
      continue;
    }
    if (!/\.tsx?$/.test(entry.name)) continue;
    if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
    out.push(rel);
  }
  return out;
}

/** `src`-relative paths of every non-test file mentioning `needle`. */
function filesMentioning(needle: string): string[] {
  return listSourceFiles()
    .filter((rel) => read(rel).includes(needle))
    .sort();
}

// The channel's own module. Excluded from the caller sets below because it
// declares them; everything else that names them is a call site.
const CHANNEL_MODULE = "legal/legalAcceptanceRecheck.ts";

/**
 * #1398 — the two legal-acceptance channels answer different questions, and the
 * difference is only enforceable at the call sites.
 *
 *  - `requestLegalAcceptanceRecheck` = "acceptance may have just become
 *    required". Automatic. The API client fires it on every authenticated 428.
 *  - `requestLegalAcceptancePrompt` = "the member asked to see the Terms
 *    prompt". Member-initiated ONLY, because it is the one thing allowed to
 *    clear the dismissal #1361 deliberately made sticky.
 *
 * Wiring the prompt channel into the client's 428 handler would look like a
 * one-line improvement and would quietly revert #1361 into a reminder that
 * re-opens on every guarded request. This is the cheapest permanent fence.
 */
describe("legal acceptance prompt channel is member-initiated only (#1398)", () => {
  const clientSource = read("api/client.ts");

  it("the API client never fires the prompt channel from its 428 path", () => {
    expect(clientSource).not.toContain("requestLegalAcceptancePrompt");
  });

  it("the API client still fires the automatic recheck channel on a 428", () => {
    expect(clientSource).toContain("requestLegalAcceptanceRecheck()");
    expect(clientSource).toContain("response.status === 428 && token");
  });

  /*
   * A glob over the whole of `apps/app/src`, not a list of files to check.
   *
   * The previous shape scanned four named modules for the call, so a new
   * automatic caller added in ANY other file passed the suite. That is the one
   * mistake this test exists to catch: `requestLegalAcceptancePrompt` is a
   * module-level broadcast that unconditionally runs `setDismissedRevision(null)`,
   * so a single stray caller anywhere degrades #1361's sticky dismissal into a
   * nag on every screen — with no type error and no runtime symptom in en/dev.
   *
   * Exact-set equality, so it fails closed: a new caller is a failure until
   * somebody adds it here deliberately and justifies why it is member-initiated.
   */
  it("every caller in the whole app is a member-tapped consent-wall handler", () => {
    const callers = filesMentioning("requestLegalAcceptancePrompt").filter(
      (rel) => rel !== CHANNEL_MODULE,
    );

    /*
     * #1390 added the two GoGoLink screens, and they belong here for exactly the
     * reason the fence demands: both fire ONLY from `onReviewTerms` on a
     * `ShopRedirectOverlay` the member is looking at — the same "Review Terms
     * now" tap Shop Detail already had, on the paths #1402 did not cover.
     * Neither fires from a 428, a mount, an effect, or a poll.
     *
     * #1440 added the two `/profile*` surfaces, and they belong here for the
     * same reason. Both fire from a control the member is looking at and that
     * names the remedy — `CustomerAccountResourceState`'s primary "Review Terms
     * now" button on the 428 error state, and `useProfileAvatarUpload`'s
     * `reviewTerms`, which `ProfileHeroCard` reaches only by pressing an avatar
     * badge relabelled "Review Terms now". Neither fires from the 428 that
     * produced the state, from a mount, an effect, or a poll: the refusal sets a
     * flag that changes what the control says, and the member decides whether to
     * press it.
     *
     * These two are the reason #1440 existed — the gate's path allowlist made
     * this channel a silent no-op on /profile*, so the fix pairs a caller here
     * with the gate change that lets a member-initiated prompt cross the
     * allowlist. A caller added here without that pairing still reaches nothing.
     *
     * The GoGoPass v2 paywall (brief section 3, "terms reacceptance") belongs
     * here for the same reason. It fires ONLY from `reviewTerms`, the handler
     * of the "Review Terms" button on the card it shows when the server's
     * admission reason is `terms_required`. The member reads that card and
     * decides whether to press it; nothing fires from the status fetch, a
     * mount, an effect, or a poll. `/membership` is outside the gate's path
     * allowlist, so the request reaches a mounted gate.
     *
     * The v2 Daily Rewards card (owner decision 2026-09-27: claiming needs the
     * latest Terms) belongs here for the same reason. `useDailyCheckin`'s
     * `reviewTerms` is bound only to the card's "Review Terms now" button, which
     * the card shows after a 428 on the status read or on a claim; the 428 sets
     * a flag that swaps the card's action, and the member decides whether to
     * press it. It never fires from the 428, a mount, an effect, or a poll, and
     * it renders on Home, where the gate already answers this channel.
     *
     * The set stays exact. A caller added without a member tap behind it is
     * still the failure this test exists to catch, and seven entries make that
     * easier to slip past than one — so the justification above has to be
     * extended, not the list quietly appended to.
     */
    expect(callers).toEqual([
      "account/CustomerAccountResourceState.tsx",
      "hooks/useProfileAvatarUpload.ts",
      "rewards/dailyCheckin/useDailyCheckin.ts",
      "screens/CustomerGoLinkScreen.tsx",
      "screens/CustomerHomeScreen.tsx",
      "screens/CustomerShopDetailScreen.tsx",
      "screens/v2/membership/MembershipV2Screen.tsx",
    ]);
  });

  /*
   * The other half of the set: exactly one subscriber, the gate itself. A second
   * subscriber would be a second thing clearing dismissals on a member tap, and
   * the count is the only place that is visible.
   */
  it("the only subscriber in the whole app is the legal gate", () => {
    const subscribers = filesMentioning("subscribeLegalAcceptancePrompt").filter(
      (rel) => rel !== CHANNEL_MODULE,
    );

    expect(subscribers).toEqual(["legal/LegalReacceptanceGate.tsx"]);
  });

  /*
   * Guards the guard. `filesMentioning` walking the wrong root, or a glob that
   * silently matches nothing, would make every assertion above vacuously true
   * against an empty set.
   */
  it("the source walk actually reaches the app's modules", () => {
    const files = listSourceFiles();

    expect(files.length).toBeGreaterThan(200);
    expect(files).toContain("api/client.ts");
    expect(files).toContain("screens/CustomerShopDetailScreen.tsx");
    expect(files).toContain("legal/LegalReacceptanceGate.tsx");
  });

  /*
   * #1398 — the remedy tap must branch on the channel's reach. Firing and
   * tearing the wall down regardless is what left a member with an unmounted
   * gate tapping a button and observing nothing at all.
   */
  it("the caller keeps the wall up when nothing took the request", () => {
    const shopDetail = read("screens/CustomerShopDetailScreen.tsx");

    expect(shopDetail).toContain("if (requestLegalAcceptancePrompt() === 0)");
  });
});
