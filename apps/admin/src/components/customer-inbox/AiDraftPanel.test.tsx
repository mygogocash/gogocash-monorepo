// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminV2SupportAiDraft } from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AiDraftBox from "@/redesign/customer-inbox/AiDraftBox";

import AiDraftPanel from "./AiDraftPanel";

const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: http }));

const DRAFT: AdminV2SupportAiDraft = {
  messageId: "m2",
  kind: "draft",
  decision: "reply",
  bubbles: ["สวัสดีค่ะ", "ถอนภายใน 3–5 วันทำการค่ะ"],
  sticker: false,
  handoffReason: null,
  handoffPriority: null,
  summaryForStaff: null,
  recheck: ["withdraw-time"],
  confidence: "high",
  lookupsUsed: ["get_current_facts"],
  createdAt: "2026-12-02T03:00:00.000Z",
};

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{node}</QueryClientProvider>,
  );
}

// Both inbox pages draw the same hook; each case runs on both.
const PAGES = [
  {
    name: "classic panel",
    draw: (props: {
      canManage: boolean;
      latest: string | null;
      onUse: (text: string) => void;
    }) => (
      <AiDraftPanel
        threadId="t1"
        canManage={props.canManage}
        latestCustomerMessageId={props.latest}
        onUse={props.onUse}
      />
    ),
  },
  {
    name: "redesign box",
    draw: (props: {
      canManage: boolean;
      latest: string | null;
      onUse: (text: string) => void;
    }) => (
      <AiDraftBox
        threadId="t1"
        mayWrite={props.canManage}
        latestCustomerMessageId={props.latest}
        onUse={props.onUse}
      />
    ),
  },
];

describe.each(PAGES)("AI draft ($name)", ({ draw }) => {
  beforeEach(() => {
    http.get.mockReset();
    http.post.mockReset();
  });
  afterEach(cleanup);

  it("draws nothing while drafts are off and there is no draft", async () => {
    http.get.mockResolvedValue({ data: { enabled: false, draft: null } });
    const { container } = renderWith(
      draw({ canManage: true, latest: "m2", onUse: vi.fn() }),
    );
    await waitFor(() => expect(http.get).toHaveBeenCalled());
    expect(container.querySelector("section")).toBeNull();
  });

  it("drafts on request and fills the reply box only on Use draft", async () => {
    http.get.mockResolvedValue({ data: { enabled: true, draft: null } });
    http.post.mockResolvedValue({
      data: { enabled: true, draft: DRAFT, duplicate: false },
    });
    const onUse = vi.fn();
    renderWith(draw({ canManage: true, latest: "m2", onUse }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Draft with AI" }),
    );
    expect(await screen.findByText("ถอนภายใน 3–5 วันทำการค่ะ")).toBeTruthy();
    expect(screen.getByText(/Withdrawal time/)).toBeTruthy();
    expect(http.post).toHaveBeenCalledWith("/admin/customer-inbox/t1/ai-draft");
    expect(onUse).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Use draft" }));
    expect(onUse).toHaveBeenCalledWith("สวัสดีค่ะ\n\nถอนภายใน 3–5 วันทำการค่ะ");
  });

  it("shows a stored draft read-only to a viewer", async () => {
    http.get.mockResolvedValue({ data: { enabled: true, draft: DRAFT } });
    renderWith(draw({ canManage: false, latest: "m2", onUse: vi.fn() }));
    expect(await screen.findByText("สวัสดีค่ะ")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use draft" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Draft/ })).toBeNull();
  });

  it("says when the customer wrote again after the draft", async () => {
    http.get.mockResolvedValue({ data: { enabled: true, draft: DRAFT } });
    renderWith(draw({ canManage: true, latest: "m3", onUse: vi.fn() }));
    expect(
      await screen.findByText(/wrote again after this draft/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Draft with AI" })).toBeTruthy();
  });

  it("shows a handoff with its reason and no Use draft", async () => {
    http.get.mockResolvedValue({
      data: {
        enabled: true,
        draft: {
          ...DRAFT,
          kind: "handoff",
          decision: null,
          bubbles: [],
          handoffReason: "budget_spent",
          recheck: [],
          confidence: null,
        },
      },
    });
    renderWith(draw({ canManage: true, latest: "m2", onUse: vi.fn() }));
    expect(await screen.findByText(/AI budget is used up/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use draft" })).toBeNull();
  });

  it("shows the server's words when a draft is refused", async () => {
    http.get.mockResolvedValue({ data: { enabled: true, draft: null } });
    http.post.mockRejectedValue(
      Object.assign(new Error("Request failed"), {
        isAxiosError: true,
        response: {
          status: 409,
          data: {
            statusCode: 409,
            code: "SUPPORT_AI_NO_CUSTOMER_MESSAGE",
            message: "This chat has no customer message to answer yet.",
          },
        },
      }),
    );
    renderWith(draw({ canManage: true, latest: null, onUse: vi.fn() }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Draft with AI" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /no customer message|Couldn't get a draft/,
    );
  });
});
