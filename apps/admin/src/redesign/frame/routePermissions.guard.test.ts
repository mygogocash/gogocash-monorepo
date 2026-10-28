import { describe, expect, it } from "vitest";

import { permissionForRoute } from "@/lib/rbac";

import { FRAME_SECTIONS } from "./frameNav";

/**
 * #4359: every page the frame menu opens needs a view permission, or a
 * reason it is open to every admin role. A new v2 page route lands without a
 * permission only by being added here, in review.
 */
const NO_STATED_REASON =
  "No permission on origin/main and no stated reason; flagged on #4359 for a decision.";

const OPEN_ON_PURPOSE: Record<string, string> = {
  "/feature-status":
    "Read-only; the API allows every admin role (#2886). Founder choice pending on #4359.",
  // The sidebar gates these four (conversion:view, fee:view, users:view), but no
  // route-guard prefix matches them, so a direct URL is not blocked.
  "/referral-payouts": NO_STATED_REASON,
  "/referral-programme": NO_STATED_REASON,
  "/invite-funnel": NO_STATED_REASON,
  "/invite-claims": NO_STATED_REASON,
  // frameNav.test.ts pins this one as ungated; no reason is written anywhere.
  "/support": NO_STATED_REASON,
};

/** Every path the frame menu opens, without its query string or hash. */
const FRAME_PATHS = [
  ...new Set(
    FRAME_SECTIONS.flatMap((section) =>
      section.groups.flatMap((group) =>
        group.items.map((item) => item.path.split(/[?#]/)[0]),
      ),
    ),
  ),
];

describe("frame menu route permissions", () => {
  it("every frame menu path has a view permission or is open on purpose", () => {
    const ungated = FRAME_PATHS.filter(
      (path) => permissionForRoute(path) === null && !(path in OPEN_ON_PURPOSE),
    );
    expect(ungated).toEqual([]);
  });

  it("the open list holds no stale entries", () => {
    const stale = Object.keys(OPEN_ON_PURPOSE).filter(
      (path) =>
        !FRAME_PATHS.includes(path) || permissionForRoute(path) !== null,
    );
    expect(stale).toEqual([]);
  });
});
