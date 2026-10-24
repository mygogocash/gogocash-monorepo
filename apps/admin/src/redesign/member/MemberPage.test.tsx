// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MemberHub from "./MemberHub";
import MemberRoute from "./MemberRoute";
import { memberLinks } from "./memberLinks";
import { buildMemberHub, type MemberSource } from "./memberModel";

const h = vi.hoisted(() => ({ search: "" }));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "user-1" }),
  useSearchParams: () => new URLSearchParams(h.search),
}));

afterEach(() => {
  cleanup();
  h.search = "";
});

const ready: MemberSource = {
  routeUserId: "user-1",
  fromMyCashback: false,
  creditScoreEnabled: false,
  gogoPassEnabled: false,
  user: {
    username: "somchai.p",
    fullName: "Somchai Jaidee",
    email: "somchai@example.com",
  },
  myCashbackOnly: false,
  totals: [{ status: "approved", totalTHB: 10 }],
  withdrawals: [],
  ggcPending: false,
  ggcError: false,
  ggcNet: 10,
  mcb: { isPending: false, isError: false },
  myCashback: null,
  myCashbackState: "ready",
  membership: null,
  subscription: null,
  wallet: { state: "active" },
  referral: {
    state: "ready",
    friends: 0,
    conversions: 0,
    earned: 0,
    inviteUrl: "https://app.example/?ref=K7M2QX",
  },
};

describe("MemberHub", () => {
  it("renders the member and leaves activity, login, and a QR off the page", () => {
    render(
      <MemberHub
        model={buildMemberHub(ready)}
        links={memberLinks("user-1", null, false)}
      />,
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Somchai Jaidee" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Activity" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Login and tracking history" }),
    ).toBeNull();
    expect(screen.queryByRole("link", { name: /qr/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /download/i })).toBeNull();
    expect(screen.queryByText("Last login")).toBeNull();
    expect(screen.queryByText("Sample data")).toBeNull();
    const profile = screen
      .getByRole("heading", { name: "Profile details" })
      .closest("section");
    expect(profile).toBeTruthy();
    expect(
      within(profile as HTMLElement)
        .getByRole("link", { name: "View all Profile details" })
        .getAttribute("href"),
    ).toContain("section=profile");
  });
});

describe("MemberRoute", () => {
  it("keeps today's page when classic=1", () => {
    h.search = "classic=1&tab=user";
    render(<MemberRoute legacy={<p>Old member page</p>} />);
    expect(screen.getByText("Old member page")).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Somchai Jaidee" }),
    ).toBeNull();
  });
});
