// @vitest-environment happy-dom
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminNotificationInboxResponse } from "@gogocash/contracts";

const queryState = vi.hoisted(() => ({
  value: {} as {
    data?: AdminNotificationInboxResponse;
    isLoading: boolean;
    isError: boolean;
    error?: unknown;
  },
}));

const mutations = vi.hoisted(() => ({
  markRead: vi.fn(),
  markAll: vi.fn(),
}));

// One shared client across renders so a test can assert what a mutation wrote
// to the cache. Fresh spies per call would drop the optimistic write on the
// floor and every optimism assertion would vacuously pass.
const queryClient = vi.hoisted(() => ({
  invalidateQueries: vi.fn(),
  getQueryData: vi.fn(),
  setQueryData: vi.fn(),
}));

type MutationConfig = {
  mutationFn: (v: unknown) => unknown;
  onMutate?: (v: unknown) => unknown;
  onError?: (err: unknown, vars: unknown, ctx: unknown) => unknown;
};

// The read-all mutation's own config, so a test can drive its rollback branch
// directly instead of faking a rejected request through the mocked client.
const markAllConfig = vi.hoisted(() => ({
  value: undefined as MutationConfig | undefined,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => queryState.value,
  useQueryClient: () => queryClient,
  // One shared factory for both mutations: the component distinguishes them by
  // which callback it invokes, and the spies below record that. `onMutate` runs
  // for real, because the optimistic cache write is the behaviour under test.
  useMutation: (config: MutationConfig) => {
    const isReadAll = config.mutationFn.length === 0;
    if (isReadAll) markAllConfig.value = config;
    return {
      mutate: (vars: unknown) => {
        config.onMutate?.(vars);
        (isReadAll ? mutations.markAll : mutations.markRead)(vars);
      },
      isPending: false,
    };
  },
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import NotificationDropdown from "./NotificationDropdown";

function inbox(
  overrides?: Partial<AdminNotificationInboxResponse>,
): AdminNotificationInboxResponse {
  return {
    items: [
      {
        key: "w:507f1f77bcf86cd799439011",
        kind: "withdrawal_pending",
        entityId: "507f1f77bcf86cd799439011",
        title: "New withdrawal request",
        primary: "niwat",
        secondary: "1,500 THB",
        occurredAt: new Date(Date.now() - 120_000).toISOString(),
        href: "/withdraw",
        read: false,
      },
      {
        key: "o:507f1f77bcf86cd799439012",
        kind: "offer_pending_review",
        entityId: "507f1f77bcf86cd799439012",
        title: "New brand pending review",
        primary: "Banana IT TH",
        secondary: "optimise",
        occurredAt: new Date(Date.now() - 3_600_000).toISOString(),
        href: "/brands/pending/507f1f77bcf86cd799439012",
        read: false,
      },
    ],
    unreadCount: 2,
    hasMore: false,
    ...overrides,
  };
}

function openBell() {
  render(<NotificationDropdown />);
  const bell = document.querySelector("button.dropdown-toggle");
  fireEvent.click(bell as HTMLButtonElement);
  expect(screen.getByText("Notification")).toBeTruthy();
}

beforeEach(() => {
  queryState.value = { data: inbox(), isLoading: false, isError: false };
  mutations.markRead.mockReset();
  mutations.markAll.mockReset();
  queryClient.invalidateQueries.mockReset();
  queryClient.setQueryData.mockReset();
  queryClient.getQueryData.mockReset();
});

afterEach(cleanup);

describe("NotificationDropdown", () => {
  /**
   * The bell previously rendered three hardcoded withdrawals and claimed
   * "Alert sent to info@gogocash.co" for each. Neither the rows nor the alert
   * existed, and both shipped to production. These two assertions are the fence.
   */
  it("invents nothing and claims no email that the API does not send", () => {
    openBell();

    const text = document.body.textContent ?? "";
    expect(text).not.toContain("info@gogocash.co");
    expect(text).not.toContain("Alert sent to");
    for (const ghost of ["Alice Smith", "Bob Johnson", "Charlie Lee"]) {
      expect(text).not.toContain(ghost);
    }
  });

  it("renders both sections from the server payload", () => {
    openBell();

    expect(screen.getByText("niwat")).toBeTruthy();
    expect(screen.getByText("1,500 THB")).toBeTruthy();
    expect(screen.getByText("Banana IT TH")).toBeTruthy();
    expect(screen.getByText("optimise")).toBeTruthy();
  });

  it("uses the server-owned href rather than rebuilding the route", () => {
    openBell();

    expect(screen.getByText("Banana IT TH").closest("a")).toHaveAttribute(
      "href",
      "/brands/pending/507f1f77bcf86cd799439012",
    );
  });

  it("marks a row read by its key when clicked", () => {
    openBell();

    fireEvent.click(screen.getByText("niwat"));

    expect(mutations.markRead).toHaveBeenCalledWith([
      "w:507f1f77bcf86cd799439011",
    ]);
  });

  it("shows the unread count from the server", () => {
    openBell();

    expect(screen.getByText("unread (2)")).toBeTruthy();
  });

  it("shows 50+ rather than a false exact count when the window saturated", () => {
    queryState.value = {
      data: inbox({ unreadCount: 50, hasMore: true }),
      isLoading: false,
      isError: false,
    };

    openBell();

    expect(screen.getByText("unread (50+)")).toBeTruthy();
  });

  it("keeps Read all enabled for every admin, because only the API can judge the role", () => {
    // apps/admin/src/lib/rbac/roles.ts collapses API `support` and `approver`
    // into one frontend `viewer`, so a disabled button here would guess wrong.
    openBell();

    const button = screen.getByText("Read all") as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    fireEvent.click(button);
    expect(mutations.markAll).toHaveBeenCalled();
  });

  /**
   * #1863: the badge has to react to "Read all" in the same render, the way a
   * single row already does. Without an optimistic write the count sat at its
   * old value until the refetch landed, which reads as a dead button.
   */
  it("clears the badge optimistically on Read all, not a round trip later", () => {
    queryClient.getQueryData.mockReturnValue(inbox());

    openBell();
    fireEvent.click(screen.getByText("Read all"));

    expect(queryClient.setQueryData).toHaveBeenCalled();
    const written = queryClient.setQueryData.mock.calls.at(-1)?.[1] as
      | AdminNotificationInboxResponse
      | undefined;
    expect(written?.unreadCount).toBe(0);
    expect(written?.items.every((item) => item.read)).toBe(true);
  });

  it("rolls the badge back when Read all is refused", () => {
    const previous = inbox();
    queryClient.getQueryData.mockReturnValue(previous);

    openBell();
    fireEvent.click(screen.getByText("Read all"));
    queryClient.setQueryData.mockClear();

    // The rollback path is the same contract the single-row mutation honours:
    // a silently reverted badge would look like a glitch, not a refusal.
    const onError = markAllConfig.value?.onError;
    expect(onError).toBeTypeOf("function");
    onError?.(new Error("forbidden"), undefined, { previous });

    expect(queryClient.setQueryData).toHaveBeenCalledWith(
      expect.anything(),
      previous,
    );
  });

  it("disables Read all only when there is genuinely nothing unread", () => {
    queryState.value = {
      data: inbox({ items: [], unreadCount: 0 }),
      isLoading: false,
      isError: false,
    };

    openBell();

    expect((screen.getByText("Read all") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("shows an honest empty state per section", () => {
    queryState.value = {
      data: inbox({ items: [], unreadCount: 0 }),
      isLoading: false,
      isError: false,
    };

    openBell();

    expect(screen.getByText("No new withdrawal alerts.")).toBeTruthy();
    expect(screen.getByText("No new pending brands.")).toBeTruthy();
  });

  it("hides the attention dot when nothing is unread", () => {
    queryState.value = {
      data: inbox({ items: [], unreadCount: 0 }),
      isLoading: false,
      isError: false,
    };

    render(<NotificationDropdown />);

    const badge = document.querySelector(".animate-ping")?.parentElement;
    expect(badge?.className ?? "").toContain("hidden");
  });

  it("surfaces a load failure instead of an empty inbox that looks like no work", () => {
    queryState.value = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("Service unavailable"),
    };

    openBell();

    expect(screen.getByRole("alert").textContent).toContain(
      "Service unavailable",
    );
  });
});
