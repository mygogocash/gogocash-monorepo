import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ReferrerInviteCard } from "@mobile/components/ReferrerInviteCard";

/**
 * Founder decision 2026-08-31: the inviter's picture and username, nothing
 * more. No reward promise — the reward is governed by switches this screen
 * cannot see, and a promise the product may refuse to keep is worse than
 * silence.
 */
describe("ReferrerInviteCard", () => {
  it("given a username > names the inviter", () => {
    render(
      createElement(ReferrerInviteCard, {
        avatarUrl: "https://img/nok.png",
        username: "Nok",
      }),
    );
    expect(screen.getByTestId("referrer-invite-card")).toBeTruthy();
    expect(screen.getByText("Nok")).toBeTruthy();
    expect(screen.getByText(/invited you/)).toBeTruthy();
  });

  it("promises no reward", () => {
    render(
      createElement(ReferrerInviteCard, {
        avatarUrl: null,
        username: "Nok",
      }),
    );
    const text = screen.getByTestId("referrer-invite-card").textContent ?? "";
    expect(text).not.toMatch(/point|baht|฿|reward|earn|bonus/i);
  });

  it("given no username > renders nothing rather than a half-drawn card", () => {
    const { container } = render(
      createElement(ReferrerInviteCard, { avatarUrl: "https://img", username: "  " }),
    );
    expect(container.textContent).toBe("");
  });
});
