import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MissingInviterClaimCard } from "@mobile/components/MissingInviterClaimCard";

/**
 * "Somebody invited me, and it was not counted" (C3).
 *
 * The card has to say what a claim IS — a request, settled by a person, paying
 * nobody — because a member who believes they are claiming money reads a
 * rejection very differently.
 */
describe("the missing-inviter claim card", () => {
  let file: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    file = vi.fn().mockResolvedValue({ filed: true, reason: null });
  });

  function renderCard(standing: string | null = null) {
    return render(
      createElement(MissingInviterClaimCard, { file, standing } as never),
    );
  }

  it("says plainly that nothing is paid for a claim", () => {
    renderCard();

    expect(screen.getByText(/Nothing is paid for this/i)).toBeTruthy();
  });

  it("given a code and a send > then the claim is filed and confirmed", async () => {
    renderCard();

    fireEvent.change(screen.getByLabelText("Their invite code"), {
      target: { value: "K7M2QX" },
    });
    fireEvent.click(screen.getByText("Send for checking"));

    await waitFor(() =>
      expect(screen.getByText(/Sent\. Someone will check it/i)).toBeTruthy(),
    );
    expect(file).toHaveBeenCalledWith(
      expect.objectContaining({ value: "K7M2QX" }),
    );
  });

  /*
   * Each refusal is a different next action: a wrong code is worth retyping, an
   * account that already has an inviter is not.
   */
  it("given a refusal > then it says which one, not just that it failed", async () => {
    file.mockResolvedValue({ filed: false, reason: "already_referred" });
    renderCard();

    fireEvent.change(screen.getByLabelText("Their invite code"), {
      target: { value: "K7M2QX" },
    });
    fireEvent.click(screen.getByText("Send for checking"));

    await waitFor(() =>
      expect(screen.getByText(/already has an inviter/i)).toBeTruthy(),
    );
  });

  /*
   * A missing reason means the request never landed. Saying "rejected" there
   * would tell somebody we refused an invitation we never saw.
   */
  it("given the request never landed > then it asks them to try again", async () => {
    file.mockResolvedValue({ filed: false, reason: null });
    renderCard();

    fireEvent.change(screen.getByLabelText("Their invite code"), {
      target: { value: "K7M2QX" },
    });
    fireEvent.click(screen.getByText("Send for checking"));

    await waitFor(() =>
      expect(screen.getByText(/did not go through/i)).toBeTruthy(),
    );
  });

  it("given a claim already waiting > then there is nothing to type", () => {
    renderCard("pending");

    expect(screen.queryByText("Send for checking")).toBeNull();
    expect(screen.getByText(/already have a request waiting/i)).toBeTruthy();
  });

  it("given a settled claim > then it says where it stands", () => {
    renderCard("approved");

    expect(screen.getByText(/Your inviter is set/i)).toBeTruthy();
  });
});

describe("the missing-inviter claim card in Thai", () => {
  it("translates every line it can render", async () => {
    const { translateCopy } = await import("@mobile/i18n/messages");
    const { webReferralPage } = await import("@mobile/design/webDesignParity");
    const copy = webReferralPage.claim;

    const untranslated = [
      copy.title,
      copy.description,
      copy.inputLabel,
      copy.actionLabel,
      copy.busyLabel,
      copy.filedLabel,
      copy.pendingLabel,
      copy.approvedLabel,
      copy.rejectedLabel,
      copy.refusals.already_pending,
      copy.refusals.already_referred,
      copy.refusals.self_referral,
      copy.refusals.unknown_code,
      copy.refusals.window_closed,
    ].filter((line) => translateCopy(line, "th") === line);

    expect(untranslated).toEqual([]);
  });
});
