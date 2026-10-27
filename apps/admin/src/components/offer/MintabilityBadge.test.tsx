// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import MintabilityBadge from "./MintabilityBadge";
import type { MintabilityReason } from "@/types/api";

afterEach(() => cleanup());

describe("MintabilityBadge", () => {
  it("renders nothing when the offer can mint", () => {
    const { container } = render(
      <MintabilityBadge mintability={{ can_mint: true, reason: "ok" }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  // The API drops the field when its supplementary liveness query fails. A
  // missing badge is the intended degradation — never a false "cannot mint".
  it("renders nothing when the field is absent", () => {
    const { container } = render(<MintabilityBadge />);
    expect(container).toBeEmptyDOMElement();
  });

  // Lazada's case. The label has to name the remedy, not just the symptom —
  // a generic "cannot mint" is what made this class of breakage expensive.
  it("names the pasted-link case and its remedy", () => {
    render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "no_provider_for_source" }}
      />,
    );
    expect(screen.getByText(/cannot mint/i)).toBeInTheDocument();
    expect(screen.getByTitle(/attach a partner campaign/i)).toBeInTheDocument();
  });

  it("distinguishes disabled from pending review", () => {
    render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "disabled" }}
      />,
    );
    expect(screen.getByText(/disabled/i)).toBeInTheDocument();
    cleanup();

    render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "pending_review" }}
      />,
    );
    expect(screen.getByText(/pending review/i)).toBeInTheDocument();
  });

  it("renders a badge for every non-ok reason", () => {
    const reasons: Exclude<MintabilityReason, "ok">[] = [
      "no_provider_for_source",
      "disabled",
      "pending_review",
      "rejected",
      "partner_unavailable",
    ];
    for (const reason of reasons) {
      const { container } = render(
        <MintabilityBadge mintability={{ can_mint: false, reason }} />,
      );
      expect(container).not.toBeEmptyDOMElement();
      cleanup();
    }
  });

  // #4108: a hide is not promised a return. Only a programme hidden for a saved
  // reason may come back, and only after a sync and its checks; anything else
  // needs an admin.
  it("does not promise a return for every hidden programme", () => {
    render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "partner_unavailable" }}
      />,
    );
    expect(
      screen.getByTitle(
        "Hidden. An Involve programme hidden for a saved reason may come back after a catalogue sync once its link opens the shop and it passes the go-live checks; otherwise an admin must un-hide it.",
      ),
    ).toBeInTheDocument();
  });

  // can_mint is authoritative and reason is advisory, so a contradictory
  // payload must follow the boolean: showing a warning on a brand that mints
  // fine is noise, but hiding one on a brand that cannot is the failure this
  // feature exists to prevent.
  it("suppresses the badge when can_mint is true despite a failure reason", () => {
    const { container } = render(
      <MintabilityBadge mintability={{ can_mint: true, reason: "disabled" }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  /*
   * #1835 — an offer with no reviewed `merchant_domains` mints FINE whenever the
   * member's URL happens to share a host with `preview_url`, so `can_mint` is
   * true and the old contract rendered nothing. That silence is the bug: the row
   * looks configured while a member on a sibling regional host gets a Shop Now
   * button that never works. It was the state of all 262 production offers.
   */
  it("warns about a preview_url-only authority even though the offer mints", () => {
    const { container } = render(
      <MintabilityBadge
        mintability={{
          can_mint: true,
          reason: "ok",
          product_authority: "preview_url_fallback",
        }}
      />,
    );
    expect(container.textContent).toContain("Needs merchant domains");
  });

  it("stays quiet once domains are reviewed", () => {
    const { container } = render(
      <MintabilityBadge
        mintability={{
          can_mint: true,
          reason: "ok",
          product_authority: "reviewed",
        }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("leads with the blocking reason, not the domains warning", () => {
    // A disabled offer serves nothing at all; naming its missing domains first
    // would point the operator at the smaller of two problems.
    const { container } = render(
      <MintabilityBadge
        mintability={{
          can_mint: false,
          reason: "disabled",
          product_authority: "preview_url_fallback",
        }}
      />,
    );
    expect(container.textContent).toContain("Cannot mint — disabled");
    expect(container.textContent).not.toContain("Needs merchant domains");
  });

  it("renders nothing when an older API omits the field", () => {
    const { container } = render(
      <MintabilityBadge mintability={{ can_mint: true, reason: "ok" }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
