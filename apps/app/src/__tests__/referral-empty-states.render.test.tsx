import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Same seam the sibling referral render suite mocks (expo-localization needs the
// native `expo` global that does not exist under happy-dom).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// Switchable resource seam: "fixtures" defers to the real hook (fixture rows →
// a filterable list), "empty" simulates the backend answering with no invites at
// all (liveRows = []) so the true zero-state is reachable in a render test.
const resourceControl = vi.hoisted(() => ({
  mode: "fixtures" as "empty" | "fixtures",
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useCustomerAccountResource: (args: unknown) => {
      if (resourceControl.mode === "empty") {
        return { data: null, retry: async () => undefined, status: "empty" };
      }
      return (
        actual.useCustomerAccountResource as (input: unknown) => unknown
      )(args);
    },
  };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

// #1864 — the invitation table adopts the shared CustomerRouteState. Zero-state
// (never invited anyone) keeps the founder invite copy; a search that matches
// nothing gets a distinct no-results answer plus a clear-search reset.
function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        FavoriteBrandsProvider,
        {},
        createElement(ToastProvider, {}, createElement(CustomerReferralScreen)),
      ),
    ),
  );
}

const ZERO_TITLE = "It's been a while since your last invite.";
const ZERO_BODY = "Share with friends and earn rewards together!";
const NO_RESULTS_TITLE = "No invites match";

afterEach(() => {
  resourceControl.mode = "fixtures";
});

describe("referral invites — zero-state vs no-results (#1864)", () => {
  it("no-results > given a search that matches nothing > shows distinct copy, not the invite pitch", () => {
    renderScreen();
    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "zzz-no-match" },
    });

    expect(screen.getByText(NO_RESULTS_TITLE)).toBeTruthy();
    expect(screen.getByText("Try a different search.")).toBeTruthy();
    // "invite your friends!" would be a lie to a member with four invites and a typo.
    expect(screen.queryByText(ZERO_TITLE)).toBeNull();
  });

  it("no-results > clear search brings the invite rows back", () => {
    renderScreen();
    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "zzz-no-match" },
    });
    expect(screen.queryByText("FriendInvite")).toBeNull();

    fireEvent.click(screen.getByText("Clear search"));

    expect(screen.queryByText(NO_RESULTS_TITLE)).toBeNull();
    expect(screen.getByText("FriendInvite")).toBeTruthy();
    expect((screen.getByPlaceholderText("Search") as HTMLInputElement).value).toBe("");
  });

  it("zero-state > given no invites at all > shows the invite copy without a reset it cannot use", () => {
    resourceControl.mode = "empty";
    renderScreen();

    expect(screen.getByText(ZERO_TITLE)).toBeTruthy();
    expect(screen.getByText(ZERO_BODY)).toBeTruthy();
    expect(screen.queryByText(NO_RESULTS_TITLE)).toBeNull();
    expect(screen.queryByText("Clear search")).toBeNull();
  });
});
