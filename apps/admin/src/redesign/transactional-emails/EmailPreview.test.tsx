// @vitest-environment happy-dom
/**
 * Page 79, #5723 slice 2.2: a message's real preview. Opened from the
 * message panel, it shows the email the server renders for a send, in a
 * frame that runs no script and shares nothing with the admin, at 375 px or
 * 600 px, in English, Thai or Vietnamese, or as its plain-text part.
 */
import type {
  AdminV2EmailCatalogEvent,
  AdminV2EmailPreview,
  AdminV2EmailPreviewQuery,
} from "@gogocash/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getEmailCatalog: vi.fn(),
  getEmailPreview: vi.fn(),
}));
vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getEmailCatalog: api.getEmailCatalog,
  getEmailPreview: api.getEmailPreview,
}));
vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { startAt } from "../testing/addressHistory";
import TransactionalEmailsPage from "./TransactionalEmailsPage";

function words(locale: "en" | "th" | "vi", subject: string) {
  return {
    locale,
    subject,
    lines: [subject],
    push: { title: subject, body: subject },
  };
}

const PAID: AdminV2EmailCatalogEvent = {
  key: "withdrawal.paid",
  label: "Withdrawal paid",
  category: "money",
  channels: ["email", "push", "line"],
  always_send: false,
  sent_by_code: true,
  words: {
    en: words("en", "We paid out your 1,290.00 THB withdrawal"),
    th: words("th", "เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว"),
    vi: words("vi", "Chúng tôi đã chi trả khoản rút 1,290.00 THB của bạn"),
  },
};

const SUBJECTS = {
  en: "We paid out your 1,290.00 THB withdrawal",
  th: "เราโอนเงินที่ถอน 1,290.00 THB ให้คุณแล้ว",
  vi: "Chúng tôi đã chi trả khoản rút 1,290.00 THB của bạn",
} as const;

/** The API's answer for one language and format, as the server shapes it. */
function preview(
  query: Required<AdminV2EmailPreviewQuery>,
  overrides: Partial<AdminV2EmailPreview> = {},
): AdminV2EmailPreview {
  const subject = SUBJECTS[query.locale];
  return {
    key: "withdrawal.paid",
    locale: query.locale,
    rendered_locale: query.locale,
    format: query.format,
    subject,
    body:
      query.format === "html"
        ? `<!DOCTYPE html><html><body><p>${query.locale} html ${subject}</p><script>parent.hacked = true</script></body></html>`
        : `${query.locale} text ${subject}\n\nGoGoCash`,
    ...overrides,
  };
}

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TransactionalEmailsPage />
    </QueryClientProvider>,
  );
}

async function openPreview() {
  const user = userEvent.setup();
  renderPage();
  await screen.findByText("Withdrawal paid");
  await user.click(screen.getByRole("button", { name: /^Withdrawal paid/ }));
  const opener = await screen.findByRole("button", { name: "Preview email" });
  await user.click(opener);
  const dialog = await screen.findByRole("dialog", {
    name: "Preview: Withdrawal paid",
  });
  return { user, dialog, opener };
}

function frameOf(dialog: HTMLElement): HTMLIFrameElement {
  const frame = dialog.querySelector("iframe");
  expect(frame).not.toBeNull();
  return frame as HTMLIFrameElement;
}

beforeEach(() => {
  startAt("/notifications?tab=catalog");
  api.getEmailCatalog.mockResolvedValue({
    events: [PAID],
    system_emails: [],
    ops_alert_count: 37,
  });
  api.getEmailPreview.mockImplementation(
    async (_key: string, query: Required<AdminV2EmailPreviewQuery>) =>
      preview(query),
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Transactional emails: the email preview (#5723 slice 2.2)", () => {
  it("does not ask the server for a preview until the admin opens one", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Withdrawal paid");
    await user.click(screen.getByRole("button", { name: /^Withdrawal paid/ }));
    await screen.findByRole("button", { name: "Preview email" });
    expect(api.getEmailPreview).not.toHaveBeenCalled();
  });

  it("opens on the English email at phone width, in a frame that runs no script and shares nothing", async () => {
    const { dialog } = await openPreview();
    expect(api.getEmailPreview).toHaveBeenCalledWith("withdrawal.paid", {
      locale: "en",
      format: "html",
    });
    await waitFor(() =>
      expect(frameOf(dialog).getAttribute("srcdoc")).toContain(
        "en html We paid out",
      ),
    );
    const frame = frameOf(dialog);
    // An empty sandbox: no allow-scripts, no allow-same-origin, no forms,
    // no pop-ups, no top navigation.
    expect(frame.hasAttribute("sandbox")).toBe(true);
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("src")).toBeNull();
    expect(frame.style.width).toBe("375px");
    expect(frame.getAttribute("title")).toBe(
      "Withdrawal paid email, English, 375 px wide",
    );
    expect(within(dialog).getByText(SUBJECTS.en)).toBeTruthy();
    expect(
      within(dialog)
        .getByRole("radio", { name: "375 px" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
  });

  it("600 px widens the same email without asking the server again", async () => {
    const { user, dialog } = await openPreview();
    await waitFor(() => expect(frameOf(dialog).style.width).toBe("375px"));
    await user.click(within(dialog).getByRole("radio", { name: "600 px" }));
    expect(frameOf(dialog).style.width).toBe("600px");
    expect(frameOf(dialog).getAttribute("title")).toBe(
      "Withdrawal paid email, English, 600 px wide",
    );
    expect(api.getEmailPreview).toHaveBeenCalledTimes(1);
  });

  it("Thai and Vietnamese ask the server for that language and show its email", async () => {
    const { user, dialog } = await openPreview();
    await waitFor(() =>
      expect(frameOf(dialog).getAttribute("srcdoc")).toContain("en html"),
    );
    await user.click(within(dialog).getByRole("radio", { name: "Thai" }));
    await waitFor(() =>
      expect(frameOf(dialog).getAttribute("srcdoc")).toContain(
        `th html ${SUBJECTS.th}`,
      ),
    );
    expect(api.getEmailPreview).toHaveBeenLastCalledWith("withdrawal.paid", {
      locale: "th",
      format: "html",
    });
    expect(within(dialog).getByText(SUBJECTS.th)).toBeTruthy();
    await user.click(within(dialog).getByRole("radio", { name: "Vietnamese" }));
    await waitFor(() =>
      expect(frameOf(dialog).getAttribute("srcdoc")).toContain(
        `vi html ${SUBJECTS.vi}`,
      ),
    );
  });

  it("Plain text shows the text part as text, with no frame and no width choice", async () => {
    const { user, dialog } = await openPreview();
    await waitFor(() => frameOf(dialog));
    await user.click(within(dialog).getByRole("radio", { name: "Plain text" }));
    expect(api.getEmailPreview).toHaveBeenLastCalledWith("withdrawal.paid", {
      locale: "en",
      format: "text",
    });
    const text = await within(dialog).findByText(/en text We paid out/);
    expect(text.tagName).toBe("PRE");
    expect(text.textContent).toBe(`en text ${SUBJECTS.en}\n\nGoGoCash`);
    expect(dialog.querySelector("iframe")).toBeNull();
    expect(within(dialog).queryByRole("radio", { name: "375 px" })).toBeNull();
    // Back to Email keeps the width chosen before.
    await user.click(within(dialog).getByRole("radio", { name: "Email" }));
    await waitFor(() => expect(frameOf(dialog).style.width).toBe("375px"));
  });

  it("says when the server sent English for Thai because the Thai words are not written", async () => {
    api.getEmailPreview.mockImplementation(
      async (_key: string, query: Required<AdminV2EmailPreviewQuery>) =>
        query.locale === "th"
          ? preview(query, {
              rendered_locale: "en",
              subject: SUBJECTS.en,
            })
          : preview(query),
    );
    const { user, dialog } = await openPreview();
    await waitFor(() => frameOf(dialog));
    expect(within(dialog).queryByText(/words are not written yet/)).toBeNull();
    await user.click(within(dialog).getByRole("radio", { name: "Thai" }));
    expect(
      await within(dialog).findByText(
        "The Thai words are not written yet, so members who read Thai get this email in English.",
      ),
    ).toBeTruthy();
  });

  it("a late answer for the language left behind never replaces the one picked since", async () => {
    let resolveEnglish: (value: AdminV2EmailPreview) => void = () => {};
    api.getEmailPreview.mockImplementation(
      (_key: string, query: Required<AdminV2EmailPreviewQuery>) =>
        query.locale === "en"
          ? new Promise<AdminV2EmailPreview>((resolve) => {
              resolveEnglish = resolve;
            })
          : Promise.resolve(preview(query)),
    );
    const { user, dialog } = await openPreview();
    expect(within(dialog).getByText("Loading the email preview")).toBeTruthy();
    await user.click(within(dialog).getByRole("radio", { name: "Thai" }));
    await waitFor(() =>
      expect(frameOf(dialog).getAttribute("srcdoc")).toContain("th html"),
    );
    resolveEnglish(preview({ locale: "en", format: "html" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(frameOf(dialog).getAttribute("srcdoc")).toContain("th html");
    expect(frameOf(dialog).getAttribute("srcdoc")).not.toContain("en html");
  });

  it("a 403 shows the server's words and no Try again", async () => {
    api.getEmailPreview.mockRejectedValue({
      status: 403,
      data: { message: "Your role cannot read message previews." },
    });
    const { dialog } = await openPreview();
    expect(
      await within(dialog).findByText(
        "Your role cannot read message previews.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    expect(dialog.querySelector("iframe")).toBeNull();
  });

  it("a failed read shows the server's reason and Try again, which reads again", async () => {
    api.getEmailPreview
      .mockRejectedValueOnce({
        status: 500,
        data: { message: "Internal server error" },
      })
      .mockImplementation(
        async (_key: string, query: Required<AdminV2EmailPreviewQuery>) =>
          preview(query),
      );
    const { user, dialog } = await openPreview();
    expect(
      await within(dialog).findByText("Could not load the email preview"),
    ).toBeTruthy();
    expect(dialog.querySelector("iframe")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(frameOf(dialog).getAttribute("srcdoc")).toContain("en html"),
    );
    expect(api.getEmailPreview).toHaveBeenCalledTimes(2);
    // Try again is gone; focus is on what took its place, inside the dialog.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("Try again answered with a refusal puts focus on the dialog's content, not the page body", async () => {
    api.getEmailPreview
      .mockRejectedValueOnce({
        status: 500,
        data: { message: "Internal server error" },
      })
      .mockRejectedValue({
        status: 403,
        data: { message: "Your role cannot read message previews." },
      });
    const { user, dialog } = await openPreview();
    await user.click(
      await within(dialog).findByRole("button", { name: "Try again" }),
    );
    expect(
      await within(dialog).findByText(
        "Your role cannot read message previews.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("an unknown message shows the server's words for it", async () => {
    api.getEmailPreview.mockRejectedValue({
      status: 404,
      data: {
        statusCode: 404,
        code: "EMAIL_TEMPLATE_NOT_FOUND",
        message: "There is no email with that key.",
      },
    });
    const { dialog } = await openPreview();
    expect(
      await within(dialog).findByText("There is no email with that key."),
    ).toBeTruthy();
  });

  it("Escape closes the preview, keeps the message open and puts focus back on Preview email", async () => {
    const { user, dialog } = await openPreview();
    await waitFor(() => frameOf(dialog));
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Preview: Withdrawal paid" }),
      ).toBeNull(),
    );
    expect(
      screen.getByRole("dialog", { name: "Withdrawal paid" }),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Preview email" }),
    );
  });

  it("Close closes the preview and puts focus back on Preview email", async () => {
    const { user, dialog } = await openPreview();
    await user.click(
      within(dialog).getByRole("button", { name: "Close preview" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Preview: Withdrawal paid" }),
      ).toBeNull(),
    );
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Preview email" }),
    );
  });

  it("opening another message's preview asks for that message, not the last one", async () => {
    const tracked: AdminV2EmailCatalogEvent = {
      ...PAID,
      key: "cashback.tracked",
      label: "Cashback tracked",
    };
    api.getEmailCatalog.mockResolvedValue({
      events: [PAID, tracked],
      system_emails: [],
      ops_alert_count: 37,
    });
    const { user, dialog } = await openPreview();
    await waitFor(() => frameOf(dialog));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Cashback tracked/ }));
    await user.click(
      await screen.findByRole("button", { name: "Preview email" }),
    );
    await screen.findByRole("dialog", { name: "Preview: Cashback tracked" });
    expect(api.getEmailPreview).toHaveBeenLastCalledWith("cashback.tracked", {
      locale: "en",
      format: "html",
    });
  });

  it("a Back that closes the message forgets its preview, so opening it again does not open the preview uninvited", async () => {
    const { user } = await openPreview();
    act(() => window.history.back());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(screen.getByRole("button", { name: /^Withdrawal paid/ }));
    await screen.findByRole("button", { name: "Preview email" });
    expect(
      screen.queryByRole("dialog", { name: "Preview: Withdrawal paid" }),
    ).toBeNull();
  });
});
