import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { InviteRecordSection } from "@mobile/components/InviteRecordSection";

/**
 * The invite record on the privacy screen (C2).
 *
 * A friend who opened an invitation has a temporary record — device, how far
 * they got — that deletes itself after 90 days. This section is how they see it
 * and how they end it early.
 */
describe("the invite record section", () => {
  let readRecord: ReturnType<typeof vi.fn>;
  let forgetRecord: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    readRecord = vi.fn().mockResolvedValue({
      deletesOn: "2026-12-14T04:00:00.000Z",
      held: 1,
    });
    forgetRecord = vi.fn().mockResolvedValue({ deleted: 1, ok: true });
  });

  function renderSection() {
    return render(
      createElement(InviteRecordSection, {
        forgetRecord,
        readRecord,
      } as never),
    );
  }

  it("given a record is held > then it says so and offers to delete it", async () => {
    renderSection();

    await waitFor(() => expect(screen.getByText("Your invite visit")).toBeTruthy());
    expect(screen.getByText("Delete it now")).toBeTruthy();
  });

  it("given a record is held > then it shows the date it disappears by itself", async () => {
    renderSection();

    await waitFor(() =>
      expect(screen.getByText(/Deletes itself on/)).toBeTruthy(),
    );
  });

  /*
   * The date follows the app's own language, not the browser's. A Thai screen
   * with an English month beside Thai words reads as a half-translated page,
   * which is what the first pass shipped.
   */
  it("given the app is in English > then the date is not the browser's format", async () => {
    renderSection();

    await waitFor(() =>
      expect(screen.getByText(/14 December 2026/)).toBeTruthy(),
    );
  });

  /*
   * Most people on this screen never opened an invitation. Telling them we hold
   * nothing about a visit they never made is noise on the one screen that has
   * to stay readable.
   */
  it("given nothing is held > then the section is not rendered at all", async () => {
    readRecord.mockResolvedValue({ deletesOn: null, held: 0 });
    renderSection();

    await waitFor(() => expect(readRecord).toHaveBeenCalled());
    expect(screen.queryByText("Your invite visit")).toBeNull();
  });

  it("given the delete succeeds > then it confirms the record is gone", async () => {
    renderSection();

    await waitFor(() => expect(screen.getByText("Delete it now")).toBeTruthy());
    screen.getByText("Delete it now").click();

    await waitFor(() =>
      expect(
        screen.getByText("Deleted. We keep nothing about your invite visit."),
      ).toBeTruthy(),
    );
    expect(forgetRecord).toHaveBeenCalled();
  });

  /*
   * Telling somebody their record is gone when the delete never happened is the
   * worst outcome on this screen, so a failure has to say so and leave the
   * button there to try again.
   */
  it("given the delete fails > then it says so and keeps the button", async () => {
    forgetRecord.mockResolvedValue({ deleted: 0, ok: false });
    renderSection();

    await waitFor(() => expect(screen.getByText("Delete it now")).toBeTruthy());
    screen.getByText("Delete it now").click();

    await waitFor(() =>
      expect(
        screen.getByText("That did not go through. Please try again."),
      ).toBeTruthy(),
    );
    expect(screen.getByText("Delete it now")).toBeTruthy();
  });
});

/**
 * `tc()` resolves Thai by looking the ENGLISH string up, so a literal the
 * catalogue does not carry renders English with nothing failing. These are the
 * only prose strings this section renders.
 */
describe("the invite record section in Thai", () => {
  it("translates every line it can render", async () => {
    const { translateCopy } = await import("@mobile/i18n/messages");
    const { webPrivacyCenterPage } = await import("@mobile/design/webDesignParity");
    const copy = webPrivacyCenterPage.inviteRecord;

    const untranslated = [
      copy.title,
      copy.description,
      copy.deletesOnTemplate,
      copy.actionLabel,
      copy.busyLabel,
      copy.doneLabel,
      copy.errorLabel,
    ].filter((line) => translateCopy(line, "th") === line);

    expect(untranslated).toEqual([]);
  });
});
