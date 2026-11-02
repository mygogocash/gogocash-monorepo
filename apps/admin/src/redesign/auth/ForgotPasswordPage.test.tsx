// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  requestPasswordReset: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    requestPasswordReset: apiMock.requestPasswordReset,
  },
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

import ForgotPasswordPage, { RESET_LINK_SENT } from "./ForgotPasswordPage";

describe("ForgotPasswordPage board states", () => {
  afterEach(() => {
    cleanup();
    apiMock.requestPasswordReset.mockReset();
  });

  it("2A Forgot password > email and Send reset link off until filled", async () => {
    await act(async () => {
      render(<ForgotPasswordPage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Forgot password" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Send reset link" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });

  it("2B Reset link sent > confirmation and back to sign in", async () => {
    const user = userEvent.setup();
    apiMock.requestPasswordReset.mockResolvedValue({
      message: RESET_LINK_SENT,
    });
    await act(async () => {
      render(<ForgotPasswordPage />);
    });

    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      RESET_LINK_SENT,
    );
    expect(
      screen.getByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });
});
