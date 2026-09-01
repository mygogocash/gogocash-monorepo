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

  // #2245 — the sentence is one translated pattern split on `{name}`, not the
  // name concatenated with a " invited you" fragment. The name must keep its
  // own node (it is styled differently) and the placeholder must never reach
  // the screen.
  it("keeps the inviter name as its own node without leaking the placeholder", () => {
    render(
      createElement(ReferrerInviteCard, {
        avatarUrl: "https://img/nok.png",
        username: "Nok",
      }),
    );
    const card = screen.getByTestId("referrer-invite-card");
    expect(screen.getByText("Nok")).toBeTruthy();
    expect(card.textContent ?? "").not.toContain("{name}");
    expect(card.textContent ?? "").toContain("Nok invited you");
  });

  it("fills the avatar label with the inviter name rather than a raw pattern", () => {
    render(
      createElement(ReferrerInviteCard, {
        avatarUrl: "https://img/nok.png",
        username: "Nok",
      }),
    );
    expect(screen.getByLabelText("Nok's profile picture")).toBeTruthy();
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
