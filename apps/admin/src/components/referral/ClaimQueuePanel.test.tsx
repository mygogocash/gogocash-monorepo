// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ClaimQueuePanel from "@/components/referral/ClaimQueuePanel";
import type { ReferralClaim } from "@/types/adminModules";

afterEach(cleanup);

function claim(extra: Partial<ReferralClaim> = {}): ReferralClaim {
  return {
    claimantId: "507f1f77bcf86cd799439022",
    claimantName: "Kittipong R.",
    decidedAt: null,
    decidedBy: null,
    decidedReason: null,
    filedAt: "2026-09-14T02:00:00.000Z",
    id: "507f1f77bcf86cd799439044",
    inviterId: "507f1f77bcf86cd799439011",
    inviterName: "Nattaporn S.",
    namedBy: "email",
    referralCode: "",
    status: "pending",
    ...extra,
  };
}

describe("ClaimQueuePanel", () => {
  it("given an empty queue > then it says nobody is waiting", () => {
    render(<ClaimQueuePanel claims={[]} onDecide={vi.fn()} />);

    expect(screen.getByText(/Nobody is waiting/i)).toBeTruthy();
  });

  it("given a waiting claim > then it names both members and how the friend was named", () => {
    render(<ClaimQueuePanel claims={[claim()]} onDecide={vi.fn()} />);

    expect(screen.getByText("Nattaporn S.")).toBeTruthy();
    expect(screen.getByText(/says they invited/i)).toBeTruthy();
    expect(screen.getByText("Kittipong R.")).toBeTruthy();
    expect(screen.getByText("by email")).toBeTruthy();
  });

  /*
   * A User ID was handed over by the friend; a phone number could have been
   * guessed. Most of an operator's judgement is that difference, so it has to
   * read differently on the row.
   */
  it("given a User ID was quoted > then the row says so rather than 'by email'", () => {
    render(
      <ClaimQueuePanel
        claims={[claim({ namedBy: "user_id" })]}
        onDecide={vi.fn()}
      />,
    );

    expect(screen.getByText("by User ID")).toBeTruthy();
  });

  /* Rows filed through the friend-side form this replaced carried a code. */
  it("given an older row with only a code > then the code still reads", () => {
    render(
      <ClaimQueuePanel
        claims={[claim({ namedBy: "", referralCode: "K7M2QX" })]}
        onDecide={vi.fn()}
      />,
    );

    expect(screen.getByText(/with code K7M2QX/i)).toBeTruthy();
  });

  /*
   * The panel has to say what approving DOES, on the panel, next to the button.
   * An operator who thinks they are paying a bonus will approve differently
   * from one who knows they are setting who earns from the next purchase.
   */
  it("given a waiting claim > then it states that approving pays nothing", () => {
    render(<ClaimQueuePanel claims={[claim()]} onDecide={vi.fn()} />);

    expect(screen.getByText(/pays nothing now/i)).toBeTruthy();
  });

  it("given approve is pressed > then the decision is sent as an approval", () => {
    const onDecide = vi.fn();
    render(<ClaimQueuePanel claims={[claim()]} onDecide={onDecide} />);

    fireEvent.click(screen.getByText("Approve"));

    expect(onDecide).toHaveBeenCalledWith({
      approve: true,
      claimId: "507f1f77bcf86cd799439044",
      reason: "",
    });
  });

  it("given reject is pressed > then the decision is sent as a rejection", () => {
    const onDecide = vi.fn();
    render(<ClaimQueuePanel claims={[claim()]} onDecide={onDecide} />);

    fireEvent.click(screen.getByText("Reject"));

    expect(onDecide).toHaveBeenCalledWith(
      expect.objectContaining({ approve: false }),
    );
  });

  it("given a settled claim > then it shows who settled it and why", () => {
    render(
      <ClaimQueuePanel
        claims={[
          claim({
            decidedAt: "2026-09-15T02:00:00.000Z",
            decidedBy: "ops@gogocash.co",
            decidedReason: "No evidence of an invitation.",
            status: "rejected",
          }),
        ]}
        onDecide={vi.fn()}
      />,
    );

    expect(screen.getByText(/ops@gogocash.co/)).toBeTruthy();
    expect(screen.getByText("No evidence of an invitation.")).toBeTruthy();
    expect(screen.queryByText("Approve")).toBeNull();
  });
});
