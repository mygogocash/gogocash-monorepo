// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminEmailCatalogEvent } from "@gogocash/contracts";

import EmailCatalogPanel from "./EmailCatalogPanel";

const api = vi.hoisted(() => ({ fetchAdminEmailCatalog: vi.fn() }));

vi.mock("@/lib/adminEmailsApi", () => api);

function event(
  key: string,
  label: string,
  sentByCode: boolean | undefined,
): AdminEmailCatalogEvent {
  return {
    key,
    label,
    category: "money",
    channels: ["email", "line"],
    always_send: false,
    sent_by_code: sentByCode,
  } as AdminEmailCatalogEvent;
}

/**
 * #5723 review L3: the classic Notifications page is what admins see while the
 * `transactional-emails` piece is off (the default), so it must not draw an
 * event nothing sends as if members got it.
 */
describe("EmailCatalogPanel (classic)", () => {
  afterEach(() => {
    cleanup();
    api.fetchAdminEmailCatalog.mockReset();
  });

  it("marks only the event the server does not send as Not sent yet", async () => {
    api.fetchAdminEmailCatalog.mockResolvedValue({
      events: [
        event("cashback.tracked", "Cashback tracked", true),
        event("cashback.confirmed", "Cashback confirmed", false),
      ],
    });

    render(<EmailCatalogPanel />);

    const confirmed = (await screen.findByText("Cashback confirmed")).closest(
      "tr",
    )!;
    expect(within(confirmed).getByText("Not sent yet")).toBeTruthy();
    const tracked = screen.getByText("Cashback tracked").closest("tr")!;
    expect(within(tracked).queryByText("Not sent yet")).toBeNull();
    expect(screen.getAllByText("Not sent yet")).toHaveLength(1);
  });

  it("claims nothing when an older server sends no flag", async () => {
    api.fetchAdminEmailCatalog.mockResolvedValue({
      events: [event("cashback.confirmed", "Cashback confirmed", undefined)],
    });

    render(<EmailCatalogPanel />);

    await screen.findByText("Cashback confirmed");
    expect(screen.queryByText("Not sent yet")).toBeNull();
  });
});
