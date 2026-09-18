import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Same seam the sibling referral render suites mock (expo-localization needs the
// native `expo` global that does not exist under happy-dom).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

/*
 * GGC-388 — "Refer a friend: opened, stuck on skeleton, then error."
 *
 * The reported symptom is one resource transition, not two bugs: `referral`
 * goes `loading` -> `error`, and `isReferralResourceBlocking` counts both as
 * blocking. The render suite is pinned to the fixture data source
 * (`vitest.render.config.ts`), which resolves every resource to "ready", so
 * neither state was reachable in a test and the failure shipped unseen.
 *
 * This seam switches ONLY the `referral` resource. `profile` still defers to
 * the real hook, so the invite link keeps resolving exactly as it does for a
 * member whose list call failed — which is the whole point: the link does not
 * come from the list.
 */
const resourceControl = vi.hoisted(() => ({
  mode: "fixtures" as "error" | "fixtures" | "loading",
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { ApiError } = await import("@mobile/api/client");
  return {
    ...actual,
    useCustomerAccountResource: (args: unknown) => {
      const resourceId = (args as { resourceId?: string } | undefined)?.resourceId;
      if (resourceId === "referral" && resourceControl.mode !== "fixtures") {
        return {
          data: null,
          endpoint: "/point/referral-list",
          error:
            resourceControl.mode === "error"
              ? // The branch that needs no network failure at all: a 200 whose
                // body is not a bare array. See customerAccountResource.ts.
                new ApiError(
                  "Unexpected referral list response shape.",
                  0,
                  "REFERRAL_LIST_RESPONSE_MALFORMED",
                )
              : null,
          retry: async () => undefined,
          source: "backend",
          status: resourceControl.mode,
        };
      }
      return (actual.useCustomerAccountResource as (input: unknown) => unknown)(args);
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

// `render` is wrapped by vitest.render.setup.ts with Theme/Locale/Favorites/Query
// providers; the screen additionally consumes useToast() for copy confirmation.
function renderScreen() {
  return render(createElement(ToastProvider, {}, createElement(CustomerReferralScreen)));
}

const ERROR_TITLE = "We could not load referral activity";
const EARN_HEADING = "Refer & Earn";
const INVITATION_HEADING = "Invitation";

afterEach(() => {
  resourceControl.mode = "fixtures";
});

describe("referral activity fails to load (GGC-388)", () => {
  it("error > surfaces the failure where the invite list would be", () => {
    resourceControl.mode = "error";
    renderScreen();

    expect(screen.getByText(ERROR_TITLE)).toBeTruthy();
    // The card prints the ApiError message verbatim, which is what turns a
    // screenshot into a diagnosis.
    expect(screen.getByText("Unexpected referral list response shape.")).toBeTruthy();
  });

  it("error > invents no invites while the real list is unavailable", () => {
    /*
     * #2348's class of bug, guarded here because this file is the only place a
     * blocking status is reachable: the table falls back to REFERRAL_INVITE_ROWS
     * whenever the data source is fixtures, which is exactly what this harness
     * pins. Reinstate the table under a blocking status and a member would read
     * four invented "Success" invites beside an error card.
     */
    resourceControl.mode = "error";
    renderScreen();

    expect(screen.queryByText("FriendInvite")).toBeNull();
    expect(screen.queryByText("DealMate")).toBeNull();
  });

  it("error > offers no tabs or search over a list that failed to load", () => {
    // A search field beside an error card says the invites arrived and were
    // merely filtered out. Both controls narrow rows that do not exist.
    resourceControl.mode = "error";
    renderScreen();

    expect(screen.queryByPlaceholderText("Search")).toBeNull();
  });

  it("error > the member can still copy and share their invite link", () => {
    resourceControl.mode = "error";
    renderScreen();

    /*
     * The invite link is built from the `profile` resource and the session —
     * never from `referralResource` — so a failed list call has no business
     * removing it. A member who came to share a link must still be able to.
     */
    expect(screen.getByText(EARN_HEADING)).toBeTruthy();
    expect(screen.getByLabelText("Copy referral link")).toBeTruthy();
    expect(screen.getByText(INVITATION_HEADING)).toBeTruthy();
  });

  it("loading > shows the skeleton in the list, not in place of the page", () => {
    resourceControl.mode = "loading";
    renderScreen();

    expect(screen.getAllByTestId("skeleton-text-line").length).toBeGreaterThan(0);
    expect(screen.getByText(EARN_HEADING)).toBeTruthy();
    expect(screen.getByLabelText("Copy referral link")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Search")).toBeNull();
    expect(screen.queryByText("FriendInvite")).toBeNull();
  });
});
