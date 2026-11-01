// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  acceptInvite: vi.fn(),
  search: new URLSearchParams("email=new%40gogocash.co&token=invite-token"),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    acceptInvite: apiMock.acceptInvite,
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => apiMock.search,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  } & Record<string, unknown>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import AcceptInvitePage, {
  ACCOUNT_READY,
  INVITE_EXPIRED_OR_USED,
} from "./AcceptInvitePage";

describe("AcceptInvitePage board states", () => {
  beforeEach(() => {
    apiMock.search = new URLSearchParams(
      "email=new%40gogocash.co&token=invite-token",
    );
  });

  afterEach(() => {
    cleanup();
    apiMock.acceptInvite.mockReset();
  });

  it("4A Accept invite > display name optional, passwords, Create account off until filled", async () => {
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Accept invite" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/display name \(optional\)/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirm password$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeDisabled();
  });

  it("4B Invite expired or used > missing token or refused invite", async () => {
    apiMock.search = new URLSearchParams();
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(INVITE_EXPIRED_OR_USED);
    expect(
      screen.getByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });

  it("4B Invite expired or used > after a refused accept", async () => {
    const user = userEvent.setup();
    apiMock.acceptInvite.mockRejectedValue({
      response: { data: { message: "Invitation expired" } },
    });
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      INVITE_EXPIRED_OR_USED,
    );
  });

  it("4C Account ready > success and go to sign in", async () => {
    const user = userEvent.setup();
    apiMock.acceptInvite.mockResolvedValue({});
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: ACCOUNT_READY }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /go to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });
});
