// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getLegalDocuments: vi.fn(),
  getLegalDocument: vi.fn(),
  getLegalHistory: vi.fn(),
  createLegalDocument: vi.fn(),
  cloneLegalDraft: vi.fn(),
  updateLegalDraft: vi.fn(),
  publishLegalDraft: vi.fn(),
  cancelScheduledLegalRevision: vi.fn(),
  archiveLegalDocument: vi.fn(),
}));
let allowed = new Set(["legal:view", "legal:manage", "legal:publish"]);

vi.mock("@/lib/api/legalApi", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api/legalApi")>(
      "@/lib/api/legalApi",
    );
  return { ...actual, ...api };
});
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => allowed.has(permission),
    canMutateGlobal: true,
    ready: true,
  }),
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

import LegalManagement from "./LegalManagement";

const document = {
  id: "draft-1",
  slug: "terms-of-service",
  type: "terms_of_service" as const,
  title: "Terms of Service / ข้อกำหนดการให้บริการ",
  version: "2.2",
  effectiveAt: "2026-08-02T00:00:00.000Z",
  publishedAt: null,
  contentSha256: "abc",
  navigation: {
    profile: true,
    footer: true,
    labelEn: "Terms of Service",
    labelTh: "ข้อกำหนดการให้บริการ",
    order: 20,
  },
  markdown:
    "# Terms of Service\n\n**Version:** 2.2\n\n# เงื่อนไขการใช้งาน\n\n**เวอร์ชัน:** 2.2",
  status: "draft" as const,
  revision: 4,
  documentRevision: 1,
  updatedAt: "2026-08-02T00:00:00.000Z",
  updatedBy: "admin@gogocash.co",
};

function renderManagement() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <LegalManagement />
    </QueryClientProvider>,
  );
}

describe("LegalManagement", () => {
  beforeEach(() => {
    allowed = new Set(["legal:view", "legal:manage", "legal:publish"]);
    api.getLegalDocuments.mockResolvedValue([document]);
    api.getLegalDocument.mockResolvedValue(document);
    api.getLegalHistory.mockResolvedValue([document]);
    api.updateLegalDraft.mockResolvedValue({ ...document, revision: 5 });
    api.createLegalDocument.mockResolvedValue({
      ...document,
      id: "draft-general-1",
      slug: "cookie-notice",
      type: "general",
      title: "Cookie Notice",
      version: "1.0",
    });
    api.publishLegalDraft.mockResolvedValue({
      ...document,
      status: "published",
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("edits one bilingual Markdown body and cancel restores the saved snapshot", async () => {
    const user = userEvent.setup();
    renderManagement();
    await user.click(await screen.findByRole("button", { name: "Edit draft" }));
    const body = screen.getByRole("textbox", { name: "Bilingual Markdown" });
    await user.clear(body);
    await user.type(body, "# Updated\n\nฉบับแก้ไข");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel editing" }));
    await user.click(screen.getByRole("button", { name: "Edit draft" }));
    expect(
      screen.getByRole("textbox", { name: "Bilingual Markdown" }),
    ).toHaveValue(document.markdown);
  });

  it("keeps editing and surfaces the API conflict when the revision is stale", async () => {
    api.updateLegalDraft.mockRejectedValueOnce({
      status: 409,
      data: { message: "This draft changed in another session. Reload it." },
    });
    const user = userEvent.setup();
    renderManagement();
    await user.click(await screen.findByRole("button", { name: "Edit draft" }));
    await user.type(
      screen.getByRole("textbox", { name: "Bilingual Markdown" }),
      "\nChanged",
    );
    await user.click(screen.getByRole("button", { name: "Save revision" }));

    expect(api.updateLegalDraft).toHaveBeenCalledWith(
      document.slug,
      document.id,
      expect.objectContaining({ expectedRevision: 4 }),
    );
    expect(
      await screen.findByRole("alert", {
        name: "This draft changed in another session. Reload it.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save revision" }),
    ).toBeInTheDocument();
  });

  it("requires confirmation for publish and hides drafting from view-only roles", async () => {
    const user = userEvent.setup();
    const first = renderManagement();
    await user.click(
      await screen.findByRole("button", { name: "Publish revision" }),
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Confirm publish" }));
    await waitFor(() => expect(api.publishLegalDraft).toHaveBeenCalledTimes(1));

    first.unmount();
    allowed = new Set(["legal:view"]);
    renderManagement();
    await screen.findByText("Revision history");
    expect(
      screen.queryByRole("button", { name: "Edit draft" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Publish revision" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create legal document" }),
    ).not.toBeInTheDocument();
  });

  it("creates a general legal document with its canonical customer route", async () => {
    const user = userEvent.setup();
    renderManagement();

    await user.click(
      await screen.findByRole("button", { name: "Create legal document" }),
    );
    await user.type(screen.getByLabelText("Public slug"), "cookie-notice");
    await user.type(screen.getByLabelText("Document title"), "Cookie Notice");
    await user.type(screen.getByLabelText("Initial version"), "1.0");
    await user.type(
      screen.getByLabelText("Initial effective date and time"),
      "2026-09-01T09:00",
    );
    await user.type(
      screen.getByLabelText("Initial bilingual Markdown"),
      "# Cookie Notice\n\n**Version:** 1.0\n\nEnglish\n\n# ประกาศคุกกี้\n\n**เวอร์ชัน:** 1.0\n\nภาษาไทย",
    );
    await user.type(screen.getByLabelText("Initial English label"), "Cookies");
    await user.type(screen.getByLabelText("Initial Thai label"), "คุกกี้");
    await user.click(screen.getByRole("button", { name: "Create draft" }));

    await waitFor(() =>
      expect(api.createLegalDocument).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: "cookie-notice",
          type: "general",
          title: "Cookie Notice",
          version: "1.0",
        }),
      ),
    );

    api.getLegalDocuments.mockResolvedValueOnce([
      {
        ...document,
        id: "general-1",
        slug: "cookie-notice",
        type: "general",
        title: "Cookie Notice",
      },
    ]);
    cleanup();
    renderManagement();
    expect(await screen.findByText("/legal/cookie-notice")).toBeInTheDocument();
  });

  it("preserves new-document input when creation fails", async () => {
    api.createLegalDocument.mockRejectedValueOnce(new Error("API unavailable"));
    const user = userEvent.setup();
    renderManagement();

    await user.click(
      await screen.findByRole("button", { name: "Create legal document" }),
    );
    await user.type(screen.getByLabelText("Public slug"), "failed-notice");
    await user.type(screen.getByLabelText("Document title"), "Failed Notice");
    await user.type(screen.getByLabelText("Initial version"), "1.0");
    await user.type(
      screen.getByLabelText("Initial effective date and time"),
      "2026-09-01T09:00",
    );
    await user.type(
      screen.getByLabelText("Initial bilingual Markdown"),
      "# Failed Notice\n\n**Version:** 1.0\n\nEnglish\n\n# ประกาศ\n\n**เวอร์ชัน:** 1.0\n\nภาษาไทย",
    );
    await user.type(screen.getByLabelText("Initial English label"), "Failed");
    await user.type(screen.getByLabelText("Initial Thai label"), "ล้มเหลว");
    await user.click(screen.getByRole("button", { name: "Create draft" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "API unavailable",
    );
    expect(screen.getByLabelText("Public slug")).toHaveValue("failed-notice");
  });
});
