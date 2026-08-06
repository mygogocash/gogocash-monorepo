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
});
