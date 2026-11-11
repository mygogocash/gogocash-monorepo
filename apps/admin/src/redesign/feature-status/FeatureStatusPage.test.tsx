// @vitest-environment happy-dom
/**
 * Page 74 (#4266): one render test per drawn state — 1A Feature status, 1B
 * With the other server switches, 1C Could not load — plus the viewer gate.
 */
import type { ComponentProps } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { httpFailure } from "../testing/errorKit";

const hook = vi.hoisted(() => ({ useFeatureStatus: vi.fn() }));
vi.mock("@/lib/api/featureStatusApi", () => hook);

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FeatureStatusPage from "./FeatureStatusPage";

/** The four 1A switches from the live admin write-up (27 Oct). */
const CORE_FOUR = [
  {
    key: "notification_campaign_sending",
    label: "Send notification campaigns",
    enabled: false,
    whenOff:
      "Campaigns can be written, previewed and saved, but not sent. Engineering turns sending on after a dry run.",
  },
  {
    key: "quest_revisions",
    label: "Change a running quest's rewards (future revisions)",
    enabled: false,
    whenOff:
      "A quest that has started keeps its rewards. To offer different rewards, create a new quest.",
  },
  {
    key: "brand_affiliate_linking",
    label: "Link a brand to Involve or a tracking URL",
    enabled: true,
    whenOff:
      "Brands can be created without a link. Engineering must finish a one-time database step before linking can be turned on.",
  },
  {
    key: "missing_order_evidence",
    label: "Customer proof on missing-order claims",
    enabled: false,
    whenOff:
      "Customers cannot attach proof yet, so claims arrive without it. This turns on once the app can upload proof.",
  },
] as const;

/** The six further switches #4362 added (board 1B examples plus the rest). */
const OTHER_SWITCHES = [
  {
    key: "floating_widget",
    label: "Floating bubble on the app home",
    enabled: true,
    whenOff: "Members see no floating bubble. Engineering turns it on.",
  },
  {
    key: "quest_tasks_v2",
    label: "New quest tasks",
    enabled: true,
    whenOff:
      "Quests keep the old task list; the new task types cannot be saved.",
  },
  {
    key: "partner_reread",
    label: "Nightly partner re-read",
    enabled: true,
    whenOff: "Partner changes are not read again at night until it is back on.",
  },
  {
    key: "support_chat",
    label: "In-app chat",
    enabled: true,
    whenOff:
      "Members cannot start a chat in the app. Chats already open stay readable here.",
  },
  {
    key: "gogopass",
    label: "GoGoPass purchases",
    enabled: false,
    whenOff:
      "Members cannot buy GoGoPass. Renewals are still charged, but current members' benefits stop within a day, because their membership is no longer checked.",
  },
  {
    key: "mycashback_adjudication",
    label: "Link a MyCashback account to its owner",
    enabled: false,
    whenOff:
      "Link owner answers that it is switched off. The contested list still works.",
  },
] as const;

const ALL_TEN = [...CORE_FOUR, ...OTHER_SWITCHES];

const REF_ID = "11111111-1111-4111-8111-111111111111";
const ABOUT = "Could not load feature status.";

afterEach(() => {
  cleanup();
  document
    .querySelectorAll("button[data-hold-focus]")
    .forEach((node) => node.remove());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

/** A read still in flight: the kit line is already on the page. */
function pendingRead(refetch = vi.fn()) {
  return {
    isPending: true,
    isLoading: true,
    isError: false,
    error: null,
    data: undefined,
    refetch,
  };
}

/** A read the server answered with a failure. */
function failedRead(error: unknown, refetch = vi.fn()) {
  return {
    isPending: false,
    isLoading: false,
    isError: true,
    error,
    data: undefined,
    refetch,
  };
}

/**
 * Park focus on a real control before a wait arrives. The page has no field
 * of its own, and the heading is not focusable, so the test holds a button
 * that stays outside the page and survives the next render.
 */
function holdFocus(): HTMLButtonElement {
  const hold = document.createElement("button");
  hold.type = "button";
  hold.dataset.holdFocus = "";
  hold.textContent = "Keep place";
  document.body.append(hold);
  hold.focus();
  return hold;
}

/** The kit's status region inside this page, empty until a wait arrives. */
function pageStatus(): HTMLElement {
  const page = document.querySelector("[data-page-width]");
  if (!(page instanceof HTMLElement)) {
    throw new Error("feature status page is not on the document");
  }
  return within(page).getByRole("status");
}

describe("FeatureStatusPage: drawn states (#4266)", () => {
  it("1A Feature status — four rows, On/Off, how many are on, each when-off line", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: CORE_FOUR,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Feature status" }),
    ).toBeTruthy();
    expect(screen.getByText("1 on")).toBeTruthy();

    const list = screen.getByRole("list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(
      within(rows[0]!).getByText("Send notification campaigns"),
    ).toBeTruthy();
    expect(
      screen.getByText(/Campaigns can be written, previewed and saved/),
    ).toBeTruthy();
    expect(
      screen.getByText("Link a brand to Involve or a tracking URL"),
    ).toBeTruthy();
    // On is on the right of the linked brand; Off for the others.
    expect(screen.getAllByText("On")).toHaveLength(1);
    expect(screen.getAllByText("Off")).toHaveLength(3);
    // Classic "Available" / "Not available yet" words stay off the redesign.
    expect(screen.queryByText("Available")).toBeNull();
    expect(screen.queryByText("Not available yet")).toBeNull();
  });

  it("1B With the other server switches — every switch the server sends, in order", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: ALL_TEN,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPage />);

    const list = screen.getByRole("list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(10);
    // One from 1A plus four of the other six.
    expect(screen.getByText("5 on")).toBeTruthy();

    expect(
      within(rows[0]!).getByText("Send notification campaigns"),
    ).toBeTruthy();
    expect(
      within(rows[4]!).getByText("Floating bubble on the app home"),
    ).toBeTruthy();
    expect(within(rows[5]!).getByText("New quest tasks")).toBeTruthy();
    expect(within(rows[6]!).getByText("Nightly partner re-read")).toBeTruthy();
    expect(
      within(rows[9]!).getByText("Link a MyCashback account to its owner"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Members see no floating bubble. Engineering turns it on.",
      ),
    ).toBeTruthy();
  });

  it("1C a 403 shows the server's words, offers no Try again, and keeps focus off the page body", async () => {
    hook.useFeatureStatus.mockReturnValue(
      failedRead(
        httpFailure(403, "This record is outside your assigned markets."),
      ),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "This record is outside your assigned markets.",
    );
    expect(screen.getByText("HTTP 403")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Report this problem" }),
    ).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
    });
  });

  it("a 500 then a 403 moves focus from the gone Try again onto the server's words", async () => {
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue(
      failedRead(httpFailure(500, "Internal server error"), refetch),
    );
    const view = render(<FeatureStatusPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);

    hook.useFeatureStatus.mockReturnValue(
      failedRead(
        httpFailure(403, "This record is outside your assigned markets."),
        refetch,
      ),
    );
    view.rerender(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "This record is outside your assigned markets.",
    );
    expect(alert).toHaveAttribute("tabindex", "-1");
    await waitFor(() => {
      expect(document.activeElement).toBe(alert);
    });
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a 500 the server wrote says the server had a problem, and Try again asks for the list again", () => {
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue(
      failedRead(httpFailure(500, "Internal server error"), refetch),
    );
    const view = render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(screen.queryByText("Internal server error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledTimes(1);

    hook.useFeatureStatus.mockReturnValue({
      isPending: false,
      isLoading: false,
      isError: false,
      data: CORE_FOUR,
      refetch,
    });
    view.rerender(<FeatureStatusPage />);
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(4);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("offline says you are offline in the status region that was there while it loaded", async () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue(pendingRead(refetch));
    const view = render(<FeatureStatusPage />);
    const region = screen.getAllByRole("status").at(-1)!;
    holdFocus();

    hook.useFeatureStatus.mockReturnValue(
      failedRead(new Error("Network Error"), refetch),
    );
    view.rerender(<FeatureStatusPage />);

    await waitFor(() => {
      expect(region).toHaveTextContent("You are offline.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("401 says the session ended and offers Sign in", () => {
    hook.useFeatureStatus.mockReturnValue(
      failedRead(httpFailure(401, "Sign in again to continue.")),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Your session ended.");
    expect(alert).toHaveTextContent("Sign in again.");
    expect(screen.getByRole("link", { name: /Sign in/ })).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("404 says it was moved or removed, shows the server's words, and offers no list link", () => {
    hook.useFeatureStatus.mockReturnValue(
      failedRead(httpFailure(404, "No such feature status.")),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("It was moved or removed.");
    expect(alert).toHaveTextContent("No such feature status.");
    // Feature status is itself the nav item. There is no parent list.
    expect(screen.queryByRole("link", { name: "Back to the list" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("409 says someone changed it and offers Reload, not Try again", () => {
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue(
      failedRead(httpFailure(409, "The switch list changed."), refetch),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(alert).toHaveTextContent("The switch list changed.");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("422 says the server did not accept the request and shows the server's words", () => {
    hook.useFeatureStatus.mockReturnValue(
      failedRead(httpFailure(422, "The date range is not valid.")),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server did not accept the request.",
    );
    expect(alert).toHaveTextContent("The date range is not valid.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("429 counts down in the status region that was there while it loaded, with no alert", async () => {
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue(pendingRead(refetch));
    const view = render(<FeatureStatusPage />);
    const region = screen.getAllByRole("status").at(-1)!;
    const hold = holdFocus();

    hook.useFeatureStatus.mockReturnValue(
      failedRead(
        httpFailure(429, "Slow down.", { "retry-after": "3" }),
        refetch,
      ),
    );
    view.rerender(<FeatureStatusPage />);

    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(region).toHaveTextContent(/Trying again in \d+ s/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(hold);
  });

  it("a failed refetch after the list loaded keeps the list and shows the error in the same status region", async () => {
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue({
      isPending: false,
      isLoading: false,
      isError: false,
      error: null,
      data: CORE_FOUR,
      refetch,
    });
    const view = render(<FeatureStatusPage />);
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(4);
    const region = pageStatus();
    const hold = holdFocus();

    hook.useFeatureStatus.mockReturnValue({
      ...failedRead(
        httpFailure(429, "Slow down.", { "retry-after": "3" }),
        refetch,
      ),
      data: CORE_FOUR,
    });
    view.rerender(<FeatureStatusPage />);

    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(pageStatus()).toBe(region);
    expect(region.textContent?.startsWith(ABOUT)).toBe(true);
    expect(region).toHaveTextContent(/Trying again in \d+ s/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(hold);
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(4);
  });

  it("a 503 with a request id shows Ref under the line, not inside the alert", () => {
    hook.useFeatureStatus.mockReturnValue(
      failedRead(
        httpFailure(503, "Counting timed out", { "x-request-id": REF_ID }),
      ),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).toHaveTextContent("Counting timed out");
    expect(screen.getByText(`Ref: ${REF_ID}`)).toBeTruthy();
    expect(alert.textContent).not.toContain(REF_ID);
  });

  it("a timed-out read says no answer came back, and never that it may have been saved", () => {
    hook.useFeatureStatus.mockReturnValue(
      failedRead({
        code: "ECONNABORTED",
        message: "timeout of 15000ms exceeded",
      }),
    );
    render(<FeatureStatusPage />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Could not load. No answer came back.");
    expect(screen.getByText("No answer · timed out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText(/may have been saved/)).toBeNull();
  });

  it("a viewer sees no edit or decision control; the list still loads", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: ALL_TEN,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPage />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(10);
  });
});
