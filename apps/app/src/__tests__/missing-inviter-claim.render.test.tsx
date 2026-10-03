import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MissingInviterClaimCard } from "@mobile/components/MissingInviterClaimCard";

/**
 * "I invited this friend, and it was never counted" (C3).
 *
 * The INVITER fills this in (owner call 2026-09-17). The card has to say what a
 * report IS — a request, settled by a person, paying nobody — because somebody
 * who believes they are claiming money reads a rejection very differently.
 */
describe("the missing-friend report card", () => {
  let file: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    file = vi.fn().mockResolvedValue({ filed: true, reason: null });
  });

  function renderCard() {
    return render(createElement(MissingInviterClaimCard, { file } as never));
  }

  function send(label: string, value: string) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByText("Send for checking"));
  }

  it("opens by saying we will help, then what to do", () => {
    renderCard();

    expect(screen.getByText(/We will help track them down/i)).toBeTruthy();
    expect(
      screen.getByText(/enter one of their details below/i),
    ).toBeTruthy();
  });

  /* Removed by the owner on 2026-09-17; the card must not grow one back. */
  it("carries no separate consent line", () => {
    renderCard();

    expect(screen.queryByText(/We only accept details/i)).toBeNull();
  });

  it("given an email and a send > then the report is filed and confirmed", async () => {
    renderCard();

    send("Your friend's email", "friend@example.com");

    await waitFor(() =>
      expect(screen.getByText(/Sent\. We will check it/i)).toBeTruthy(),
    );
    expect(file).toHaveBeenCalledWith(
      expect.objectContaining({ method: "email", value: "friend@example.com" }),
    );
  });

  /*
   * `method` is what the inviter SAID the value is, never sniffed from its
   * shape — a mistyped email becoming a failed User ID lookup would show a
   * refusal about the wrong thing.
   */
  it("given another way to name a friend > then that method is what is sent", async () => {
    renderCard();

    fireEvent.click(screen.getByText("User ID"));
    send("Your friend's User ID", "6a78a0fa0b79a708a0801222");

    await waitFor(() => expect(file).toHaveBeenCalled());
    expect(file).toHaveBeenCalledWith(
      expect.objectContaining({ method: "user_id" }),
    );
  });

  /* Where the friend finds it — the line that makes User ID askable at all. */
  it("given the User ID tab > then it says where the friend reads it", () => {
    renderCard();

    fireEvent.click(screen.getByText("User ID"));

    expect(
      screen.getByText(/They can read it on their own profile page/i),
    ).toBeTruthy();
  });

  /*
   * A value typed for one kind is never valid for the next, and a refusal about
   * an email left sitting under a phone field reads as a refusal of the phone.
   */
  it("given the method changes > then the box and any message are cleared", async () => {
    file.mockResolvedValue({ filed: false, reason: "not_found" });
    renderCard();

    send("Your friend's email", "friend@example.com");
    await waitFor(() =>
      expect(screen.getByText(/could not find an account/i)).toBeTruthy(),
    );

    fireEvent.click(screen.getByText("Phone"));

    expect(screen.queryByText(/could not find an account/i)).toBeNull();
    expect(
      (screen.getByLabelText("Your friend's phone number") as HTMLInputElement)
        .value,
    ).toBe("");
  });

  /*
   * Each refusal is a different next action: details that match nobody are
   * worth retyping, an account that already has an inviter is not.
   */
  it("given a refusal > then it says which one, not just that it failed", async () => {
    file.mockResolvedValue({ filed: false, reason: "already_referred" });
    renderCard();

    send("Your friend's email", "friend@example.com");

    await waitFor(() =>
      expect(screen.getByText(/already has an inviter/i)).toBeTruthy(),
    );
  });

  it("given the friend invited the inviter > then it says so, not try again (#2608)", async () => {
    file.mockResolvedValue({ filed: false, reason: "referral_cycle" });
    renderCard();

    send("Your friend's email", "friend@example.com");

    await waitFor(() =>
      expect(screen.getByText(/that person invited you/i)).toBeTruthy(),
    );
  });

  /*
   * A missing reason means the request never landed. Saying "rejected" there
   * would tell somebody we refused a report we never received.
   */
  it("given the request never landed > then it asks them to try again", async () => {
    file.mockResolvedValue({ filed: false, reason: null });
    renderCard();

    send("Your friend's email", "friend@example.com");

    await waitFor(() =>
      expect(screen.getByText(/did not go through/i)).toBeTruthy(),
    );
  });

  /* Once it is in, there is nothing left to type — only what happens next. */
  it("given the report is filed > then the form gives way to the confirmation", async () => {
    renderCard();

    send("Your friend's email", "friend@example.com");

    await waitFor(() =>
      expect(screen.getByText(/Sent\. We will check it/i)).toBeTruthy(),
    );
    expect(screen.queryByText("Send for checking")).toBeNull();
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
      copy.instruction,
      copy.actionLabel,
      copy.busyLabel,
      copy.filedLabel,
      copy.errorLabel,
      ...Object.values(copy.methods).flatMap((method) => [
        method.tab,
        method.label,
        method.help,
      ]),
      ...Object.values(copy.refusals),
    ].filter((line) => translateCopy(line, "th") === line);

    expect(untranslated).toEqual([]);
  });
});
