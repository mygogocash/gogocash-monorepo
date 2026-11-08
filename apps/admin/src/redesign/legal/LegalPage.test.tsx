// @vitest-environment happy-dom
/**
 * Legal (tab 73, #4265): one render check per drawn board.
 */
import React from "react";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";
import type { AdminV2LegalDocumentsResponse } from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  getLegalLibrary: vi.fn(),
  updateLegalDraft: vi.fn(),
  publishLegalDraft: vi.fn(),
  cancelScheduledLegalRevision: vi.fn(),
  archiveLegalDocument: vi.fn(),
  permissions: {
    can: vi.fn((permission: string) =>
      ["legal:view", "legal:manage", "legal:publish"].includes(permission),
    ),
    canMutateGlobal: true,
    apiRole: "superadmin" as string,
  },
}));

vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getLegalLibrary: api.getLegalLibrary,
}));

vi.mock("@/lib/api/legalApi", () => ({
  updateLegalDraft: api.updateLegalDraft,
  publishLegalDraft: api.publishLegalDraft,
  cancelScheduledLegalRevision: api.cancelScheduledLegalRevision,
  archiveLegalDocument: api.archiveLegalDocument,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import LegalPage from "./LegalPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const SAMPLE: AdminV2LegalDocumentsResponse = {
  documents: [
    {
      id: "doc-terms",
      slug: "terms-of-service",
      type: "terms_of_service",
      revision: 2,
      archivedAt: null,
      updatedAt: "2026-10-27T10:00:00.000Z",
      market: null,
    },
    {
      id: "doc-privacy",
      slug: "privacy-notice",
      type: "privacy_notice",
      revision: 1,
      archivedAt: null,
      updatedAt: "2026-10-27T10:00:00.000Z",
      market: "VN",
    },
  ],
  revisions: [
    {
      id: "rev-terms-draft",
      slug: "terms-of-service",
      type: "terms_of_service",
      title: "Terms of Service",
      version: "2.2",
      effectiveAt: "2026-11-15T03:00:00.000Z",
      publishedAt: null,
      contentSha256: "sha-draft",
      markdown: "# Terms\n\n# ข้อกำหนด",
      navigation: {
        profile: true,
        footer: true,
        labelEn: "Terms of Service",
        labelTh: "ข้อกำหนดการให้บริการ",
        order: 20,
      },
      status: "draft",
      revision: 2,
      updatedAt: "2026-10-27T10:00:00.000Z",
      updatedBy: "krit.s@gogocash.co",
    },
    {
      id: "rev-terms-live",
      slug: "terms-of-service",
      type: "terms_of_service",
      title: "Terms of Service",
      version: "2.1",
      effectiveAt: "2026-09-01T00:00:00.000Z",
      publishedAt: "2026-09-01T00:00:00.000Z",
      contentSha256: "sha-live",
      markdown: "# Terms 2.1",
      navigation: {
        profile: true,
        footer: true,
        labelEn: "Terms of Service",
        labelTh: "ข้อกำหนดการให้บริการ",
        order: 20,
      },
      status: "published",
      revision: 1,
      updatedAt: "2026-09-01T00:00:00.000Z",
      updatedBy: "ploy.k@gogocash.co",
    },
    {
      id: "rev-privacy-sched",
      slug: "privacy-notice",
      type: "privacy_notice",
      title: "Privacy Notice",
      version: "3.2",
      effectiveAt: "2026-12-01T00:00:00.000Z",
      publishedAt: null,
      contentSha256: "sha-sched",
      markdown: "# Privacy",
      navigation: {
        profile: true,
        footer: false,
        labelEn: "Privacy Notice",
        labelTh: "ประกาศความเป็นส่วนตัว",
        order: 10,
      },
      status: "scheduled",
      revision: 1,
      updatedAt: "2026-10-27T10:00:00.000Z",
      updatedBy: "mali.t",
    },
  ],
};

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <LegalPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getLegalLibrary.mockReset().mockResolvedValue(SAMPLE);
  api.updateLegalDraft.mockReset().mockResolvedValue(SAMPLE.revisions[0]);
  api.publishLegalDraft.mockReset().mockResolvedValue({
    ...SAMPLE.revisions[0],
    status: "published",
  });
  api.cancelScheduledLegalRevision.mockReset().mockResolvedValue({
    ...SAMPLE.revisions[2],
    status: "cancelled",
  });
  api.archiveLegalDocument.mockReset().mockResolvedValue({ archived: true });
  api.permissions.can.mockImplementation((permission: string) =>
    ["legal:view", "legal:manage", "legal:publish"].includes(permission),
  );
  api.permissions.canMutateGlobal = true;
  api.permissions.apiRole = "superadmin";
});

afterEach(() => {
  cleanup();
});

describe("LegalPage boards", () => {
  it("keeps the 1000px least width it had, until the page gets its own fit pass (#5707 review round 1, L2)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Legal documents" });
    expect(table.style.minWidth).toBe("1000px");
  });

  it("names every column, the Open column for screen readers only (#5705 review round 1, L3, a sibling of Untagged orders' column)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Legal documents" });
    for (const cell of within(table).getAllByRole("columnheader")) {
      expect(cell.textContent?.trim()).not.toBe("");
    }
    expect(
      within(table)
        .getByRole("columnheader", { name: "Open" })
        .querySelector(".sr-only"),
    ).toBeTruthy();
  });

  it("1A Legal > list with country All countries, status words, Add greyed", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { name: "Legal" })).toBeTruthy();
    expect(await screen.findByText("Terms of Service")).toBeTruthy();
    expect(screen.getByText("All countries")).toBeTruthy();
    expect(screen.getByText("Vietnam")).toBeTruthy();
    expect(screen.getByText("Draft")).toBeTruthy();
    expect(screen.getByText("Starts later")).toBeTruthy();
    expect(screen.getByText("Waiting on the server")).toBeTruthy();
    // Add is greyed inside StateBlock waiting (inert / aria-hidden).
    expect(screen.getByText("Add a document")).toBeTruthy();
  });

  it("1B A document opened > menu words, versions, D4 publisher", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Terms of Service");
    const opens = screen.getAllByRole("button", { name: "Open" });
    await user.click(opens[0]!);

    const panel = await screen.findByRole("dialog", {
      name: "Terms of Service",
    });
    expect(within(panel).getByText("Profile menu · Footer")).toBeTruthy();
    expect(within(panel).getByText("English")).toBeTruthy();
    expect(
      within(panel).getAllByText("Terms of Service").length,
    ).toBeGreaterThan(0);
    expect(within(panel).getByText("ข้อกำหนดการให้บริการ")).toBeTruthy();
    expect(within(panel).getByText("Admin · krit.s")).toBeTruthy();
    expect(within(panel).getByText(/Version 2\.2/)).toBeTruthy();
  });

  it("1C Write a new version > bilingual menu words and Save draft", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Terms of Service");
    await user.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    await user.click(
      await screen.findByRole("button", { name: "Write a new version" }),
    );

    expect(screen.getByLabelText("Title")).toBeTruthy();
    expect(screen.getByLabelText(/Menu words/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save draft" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Publish" })).toBeTruthy();
  });

  it("1D Publish a version > confirm dialog then publishes", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Terms of Service");
    await user.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    await user.click(await screen.findByRole("button", { name: "Publish" }));

    expect(
      await screen.findByRole("heading", { name: "Publish this version?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Publish version" }));
    await waitFor(() => expect(api.publishLegalDraft).toHaveBeenCalledTimes(1));
  });

  it("1E Cancel a scheduled version > reason required", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Privacy Notice");
    // Second Open is privacy (scheduled)
    await user.click(screen.getAllByRole("button", { name: "Open" })[1]!);
    await user.click(
      await screen.findByRole("button", { name: "Cancel schedule" }),
    );
    const cancelDialog = await screen.findByRole("dialog", {
      name: "Cancel this scheduled version?",
    });
    const confirm = within(cancelDialog).getByRole("button", {
      name: "Cancel schedule",
    });
    // Confirm stays off until a reason is typed (ConfirmDialog required).
    expect(confirm).toHaveProperty("disabled", true);
    await user.type(
      within(cancelDialog).getByLabelText("Reason"),
      "Wrong start date",
    );
    await user.click(
      within(cancelDialog).getByRole("button", { name: "Cancel schedule" }),
    );
    await waitFor(() =>
      expect(api.cancelScheduledLegalRevision).toHaveBeenCalledWith(
        "privacy-notice",
        "3.2",
        expect.objectContaining({ reason: "Wrong start date" }),
      ),
    );
  });

  it("1F Archive a document > reason required", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Terms of Service");
    await user.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    await user.click(
      await screen.findByRole("button", { name: "Archive document" }),
    );
    const archiveDialog = await screen.findByRole("dialog", {
      name: "Archive this document?",
    });
    await user.type(
      within(archiveDialog).getByLabelText("Reason"),
      "Replaced by new slug",
    );
    await user.click(
      within(archiveDialog).getByRole("button", { name: "Archive document" }),
    );
    await waitFor(() =>
      expect(api.archiveLegalDocument).toHaveBeenCalledWith(
        "terms-of-service",
        expect.objectContaining({ reason: "Replaced by new slug" }),
      ),
    );
  });

  it("1G Could not save > shows the server's words", async () => {
    const user = userEvent.setup();
    api.updateLegalDraft.mockRejectedValue({
      response: {
        status: 409,
        data: { message: "Version number 2.2 is already used." },
      },
    });
    renderPage();
    await screen.findByText("Terms of Service");
    await user.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    await user.click(
      await screen.findByRole("button", { name: "Write a new version" }),
    );
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(
      await screen.findByText("Version number 2.2 is already used."),
    ).toBeTruthy();
  });

  it("viewer (analyst@gogocash.co) sees no edit or publish controls", async () => {
    api.permissions.can.mockReturnValue(false);
    api.permissions.apiRole = "viewer";
    api.permissions.canMutateGlobal = false;
    renderPage();
    await screen.findByText("Terms of Service");
    expect(screen.queryByText("Waiting on the server")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a document" })).toBeNull();
    await userEvent.click(screen.getAllByRole("button", { name: "Open" })[0]!);
    const panel = await screen.findByRole("dialog");
    expect(
      within(panel).queryByRole("button", { name: /Write|Publish|Archive/i }),
    ).toBeNull();
  });

  it("could not load > shows the server's words and Try again", async () => {
    api.getLegalLibrary.mockRejectedValue({
      response: {
        status: 503,
        data: { message: "Legal store is offline." },
      },
    });
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Legal store is offline/);
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
  });
});

describe("LegalPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each document as an h2 card with its status, version, start, country and Open button", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Legal documents" });
    const cards = expectCards("Legal documents", /./, 2);
    const terms = cards.find((card) =>
      within(card).queryByRole("heading", { name: "Terms of Service" }),
    );
    expect(terms).toBeTruthy();
    expectCardParts(terms as HTMLElement, {
      status: "Draft",
      facts: ["Where members see it", "Version", "Start", "Country"],
      folded: ["Document"],
      action: "Open",
    });
    expect(
      within(terms as HTMLElement).getByText("All countries"),
    ).toBeTruthy();
    const privacy = cards.find((card) =>
      within(card).queryByRole("heading", { name: "Privacy Notice" }),
    );
    expectCardParts(privacy as HTMLElement, {
      status: "Starts later",
      action: "Open",
    });
  });
});
