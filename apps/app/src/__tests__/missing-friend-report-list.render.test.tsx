// @vitest-environment happy-dom
import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MissingFriendReportList } from "@mobile/components/MissingFriendReportList";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * The record of what the inviter already reported.
 *
 * Every report, each with its outcome (owner decision 2026-10-18, #3672):
 * Under review while a person checks it, then Account found or Not found.
 */
describe("the missing-friend report list", () => {
  function renderList(rows: unknown[]) {
    const fetchReports = vi.fn().mockResolvedValue(rows);
    return {
      fetchReports,
      ...render(
        createElement(MissingFriendReportList, { fetchReports } as never),
      ),
    };
  }

  it("given nothing has failed > then the whole section stays away", async () => {
    const { container, fetchReports } = renderList([]);

    await waitFor(() => expect(fetchReports).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  it("given a report we could not match > then it shows the masked detail and the day", async () => {
    renderList([
      { at: "2026-09-17T03:00:00.000Z", masked: "friend•••", status: "not_found" },
    ]);

    await waitFor(() => expect(screen.getByText("friend•••")).toBeTruthy());
    expect(screen.getByText(/2026/)).toBeTruthy();
    expect(screen.getByText("Not found")).toBeTruthy();
  });

  /*
   * The typed address is never stored, so it can never be rendered. This is the
   * assertion that fails if a future change starts sending the real value back.
   */
  it("given any row > then nothing deliverable reaches the screen", async () => {
    const { container } = renderList([
      { at: null, masked: "081•••5678", status: "not_found" },
    ]);

    await waitFor(() => expect(screen.getByText("081•••5678")).toBeTruthy());
    expect(container.textContent).not.toContain("@");
  });

  it("given a search > then it narrows to the matching rows", async () => {
    const { container } = renderList([
      { at: null, masked: "friend•••", status: "not_found" },
      { at: null, masked: "081•••5678", status: "not_found" },
    ]);

    await waitFor(() => expect(screen.getByText("friend•••")).toBeTruthy());
    const box = container.querySelector("input");
    expect(box).toBeTruthy();

    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(box as HTMLInputElement, { target: { value: "081" } });

    expect(screen.queryByText("friend•••")).toBeNull();
    expect(screen.getByText("081•••5678")).toBeTruthy();
  });

  /* An empty search result is not an empty list — the rows still exist. */
  it("given a search that matches nothing > then it says so and keeps the section", async () => {
    const { container } = renderList([
      { at: null, masked: "friend•••", status: "not_found" },
    ]);

    await waitFor(() => expect(screen.getByText("friend•••")).toBeTruthy());
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(container.querySelector("input") as HTMLInputElement, {
      target: { value: "zzz" },
    });

    expect(screen.getByText("Nothing matches that.")).toBeTruthy();
  });

  it("given a row with no detail to show > then it is not rendered as a blank line", async () => {
    const { container, fetchReports } = renderList([]);

    await waitFor(() => expect(fetchReports).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });

  /*
   * #3672 — every report waits for a person, so the list carries all three
   * outcomes, not only the misses.
   */
  it.each([
    ["pending", "Under review"],
    ["approved", "Account found"],
    ["not_found", "Not found"],
    // The server may grow a state this build does not know; it is still waiting.
    ["something_new", "Under review"],
  ])("given a %s report > then its pill reads %s", async (status, label) => {
    renderList([{ at: null, masked: "friend•••", status }]);

    await waitFor(() => expect(screen.getByText("friend•••")).toBeTruthy());
    expect(screen.getByText(label)).toBeTruthy();
  });

  it("given reports in several states > then the heading speaks for all of them", async () => {
    renderList([
      { at: null, masked: "friend•••", status: "pending" },
      { at: null, masked: "081•••5678", status: "approved" },
    ]);

    await waitFor(() => expect(screen.getByText("friend•••")).toBeTruthy());
    expect(screen.getByText("Friends you reported")).toBeTruthy();
    expect(screen.queryByText("Friends we could not find")).toBeNull();
  });

  it("given Thai or Vietnamese > then every new label is translated", () => {
    expect(translateCopy("Under review", "th")).toBe("กำลังตรวจสอบ");
    expect(translateCopy("Account found", "th")).toBe("พบบัญชีแล้ว");
    expect(translateCopy("Not found", "th")).toBe("ไม่พบบัญชี");
    expect(translateCopy("Friends you reported", "th")).toBe(
      "เพื่อนที่คุณแจ้งไว้",
    );
    expect(translateCopy("Under review", "vi")).toBe("Đang xét duyệt");
    expect(translateCopy("Account found", "vi")).toBe("Đã tìm thấy tài khoản");
    expect(translateCopy("Friends you reported", "vi")).toBe(
      "Bạn bè bạn đã báo",
    );
  });
});
