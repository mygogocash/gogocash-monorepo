// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import ReferralPersonCell from "./ReferralPersonCell";

/**
 * The person cell shared by both referral tables.
 *
 * Copied in behaviour from the GoGoCash Users table, which the owner named as
 * the reference on 2026-09-13: an avatar carrying the initial, the username,
 * then the user id with a copy button. One component rather than two copies,
 * so the main table and a member's own tab cannot drift apart.
 */

afterEach(cleanup);

describe("ReferralPersonCell", () => {
  it("given a member > then the avatar carries their initial", () => {
    render(<ReferralPersonCell name="charlie_lee_3" id="u3" who="friend" />);

    expect(screen.getByText("C")).toBeInTheDocument();
    expect(screen.getByText("charlie_lee_3")).toBeInTheDocument();
  });

  /*
   * The id, not the email: a member can sign up with a phone number and never
   * have an email, and the id is what every other admin screen searches on.
   */
  it("given a member > then the id is shown with its own copy button", () => {
    render(<ReferralPersonCell name="charlie_lee_3" id="u3" who="friend" />);

    expect(screen.getByText("ID: u3")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /copy friend user id/i }),
    ).toBeInTheDocument();
  });

  it("given the two roles > then each copy button names which one it copies", () => {
    render(<ReferralPersonCell name="somchai" id="u1" who="inviter" />);

    expect(
      screen.getByRole("button", { name: /copy inviter user id/i }),
    ).toBeInTheDocument();
  });

  /*
   * A missing name is real data, not a bug: a member can exist without a
   * username. A blank cell reads as a broken row, so it says so.
   */
  it("given a member with no username > then the cell shows a dash, not a blank", () => {
    render(<ReferralPersonCell name="" id="u7" who="friend" />);

    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("ID: u7")).toBeInTheDocument();
  });

  it("given no id at all > then it says so rather than offering an empty copy", () => {
    render(<ReferralPersonCell name="nok" id="" who="friend" />);

    expect(screen.getByText("ID: -")).toBeInTheDocument();
  });
});
